import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAME, MAX_FEEDS, MAX_ICS, MAX_NIGHTS, STAY_RECEIPT, GUARD_RECEIPT, calendarOf, occupancyDigest, stayOf, stayChecks, auditStay, guardOf, guardChecks, guardChecksFor, wishwoodNode } from '../node/wishwood-node.mjs';
import { createNode, digestOf, meshGenesis } from '../vendor/fall-kit-core/node.mjs';
import { makeIdentity, hex } from '../vendor/fall-kit-core/identity.mjs';
import { sha256 } from '../vendor/fall-kit-core/vendor/light/sha256.mjs';

const DEMO = JSON.parse(readFileSync(new URL('../data/demo-calendar.json', import.meta.url), 'utf8')).bookings;
const CAL = calendarOf(DEMO);
const hashOf = (core) => hex(sha256(new TextEncoder().encode(JSON.stringify(core))));
const ics = (uid, from, to) => 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:' + uid + '\r\nDTSTART;VALUE=DATE:' + from + '\r\nDTEND;VALUE=DATE:' + to + '\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\nEND:VCALENDAR';
const AIR = { channel: 'airbnb', cabin: 'yurt', ics: ics('hm123@airbnb.com', '20260715', '20260718') };
const BOOK = { channel: 'booking', cabin: 'yurt', ics: ics('bk456@booking.com', '20260717', '20260720') };
const DIRECT = { channel: 'direct', cabin: 'fern', ics: ics('stripe_9f2@wishwood', '20260720', '20260723') };
const SAME = { channel: 'booking', cabin: 'yurt', ics: ics('bk789@booking.com', '20260715', '20260718') };
const reseal = (answer, patch) => { const { receiptHash, ...core } = { ...answer.receipt, ...patch }; return { ...answer, receipt: { ...core, receiptHash: hashOf(core) } }; };

test('the constants', () => {
  assert.equal(NAME, 'wishwood');
  assert.deepEqual([MAX_FEEDS, MAX_ICS, MAX_NIGHTS], [8, 16384, 60]);
  assert.deepEqual(STAY_RECEIPT, ['available', 'cabin', 'calendar', 'checkin', 'checkout', 'receiptHash']);
  assert.deepEqual(GUARD_RECEIPT, ['bookings', 'clashes', 'feeds', 'receiptHash']);
});

test('calendarOf: the engine\'s canonical, merged calendar; junk is an empty one', () => {
  assert.equal(CAL.length, 10);
  assert.ok(CAL.every((r) => typeof r.cabin === 'string' && r.checkin && r.checkout));
  for (const x of [null, 5, 'x', {}, undefined]) assert.deepEqual(calendarOf(x), []);
  assert.equal(calendarOf([DEMO[0], DEMO[0]]).length, 1);
});

test('occupancyDigest: what a calendar says about occupancy, and nothing else', () => {
  const rows = CAL.map((r) => [r.cabin, r.checkin, r.checkout, r.status]);
  assert.equal(occupancyDigest(CAL), digestOf(rows));
  const renamed = CAL.map((r) => ({ ...r, guest: 'someone else', revenue: 1, id: 'x' }));
  assert.equal(occupancyDigest(renamed), occupancyDigest(CAL));
  assert.notEqual(occupancyDigest(CAL.map((r, i) => (i === 0 ? { ...r, checkout: '2026-06-24' } : r))), occupancyDigest(CAL));
  assert.notEqual(occupancyDigest(CAL.map((r, i) => (i === 0 ? { ...r, status: 'cancelled' } : r))), occupancyDigest(CAL));
  assert.notEqual(occupancyDigest(CAL.map((r, i) => (i === 0 ? { ...r, cabin: 'fern' } : r))), occupancyDigest(CAL));
  assert.notEqual(occupancyDigest(CAL.map((r, i) => (i === 0 ? { ...r, checkin: '2026-06-19' } : r))), occupancyDigest(CAL));
  assert.equal(occupancyDigest([...CAL, null, 5]), occupancyDigest(CAL));
  assert.equal(occupancyDigest(null), digestOf([]));
  assert.equal(occupancyDigest([{ cabin: 7 }]), digestOf([['7', 'undefined', 'undefined', 'undefined']]));
});

test('stayOf: the verdict on the calendar, with a receipt of the question, the verdict and the calendar\'s digest only', () => {
  const busy = stayOf(CAL, { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23' });
  assert.equal(busy.verdict, 'VERIFIED');
  assert.equal(busy.available, false);
  const core = { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23', available: false, calendar: occupancyDigest(CAL) };
  assert.deepEqual(busy.receipt, { ...core, receiptHash: hashOf(core) });
  assert.deepEqual(Object.keys(busy), ['verdict', 'available', 'receipt']);
  const free = stayOf(CAL, { cabin: 'fern', checkin: '2026-06-21', checkout: '2026-06-23', guest: 'ignored' });
  assert.equal(free.available, true);
  assert.equal(free.receipt.cabin, 'fern');
  assert.equal(stayOf(CAL, { cabin: 'yurt', checkin: '2026-06-23', checkout: '2026-06-24' }).available, true);   // checkout day is free
  assert.equal(stayOf(CAL, { cabin: 'yurt', checkin: '2026-06-22', checkout: '2026-06-23' }).available, false);
});

test('stayOf: anything but a stay question is an abstention, never a throw', () => {
  const why = (x) => stayOf(CAL, x).why;
  const at = (cabin, checkin, checkout) => ({ cabin, checkin, checkout });
  for (const x of [null, 5, 'yurt', [], undefined]) assert.equal(why(x), 'stay takes { cabin, checkin, checkout }');
  for (const c of [5, '', 'Yurt', '1yurt', 'y'.repeat(33), 'yurt house', null]) assert.equal(why(at(c, '2026-06-21', '2026-06-23')), 'a cabin is a lowercase name');
  assert.equal(stayOf(CAL, at('y'.repeat(32), '2026-06-21', '2026-06-23')).verdict, 'VERIFIED');
  assert.equal(stayOf(CAL, at('a-1', '2026-06-21', '2026-06-23')).verdict, 'VERIFIED');
  for (const [a, b] of [['2026-02-30', '2026-03-02'], ['2026-13-01', '2026-13-03'], ['2026-6-21', '2026-06-23'], ['2026-06-21', 20260623], [null, '2026-06-23'], ['2026-06-21', '2026-06-23T00']]) assert.equal(why(at('yurt', a, b)), 'the dates are real dates, YYYY-MM-DD');
  for (const [a, b] of [['2026-06-21', '2026-06-21'], ['2026-06-23', '2026-06-21'], ['2026-06-01', '2026-08-01']]) assert.equal(why(at('yurt', a, b)), 'a stay is 1 to 60 nights');
  for (const [a, b] of [['2026-06-21', '2026-06-22'], ['2026-06-01', '2026-07-30'], ['2026-06-01', '2026-07-31']]) assert.equal(stayOf(CAL, at('yurt', a, b)).verdict, 'VERIFIED');   // 1, 59 and 60 nights
  assert.equal(stayOf(null, at('yurt', '2026-06-21', '2026-06-23')).available, true);
  assert.deepEqual(Object.keys(stayOf(CAL, null)), ['verdict', 'why']);
});

test('stayChecks: an asker can check the answer says nothing but the question, the verdict and the digest', () => {
  const a = stayOf(CAL, { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23' });
  assert.equal(stayChecks(a), true);
  for (const x of [null, 5, {}, { receipt: 5 }, { ...a, receipt: null }]) assert.equal(stayChecks(x), false);
  assert.equal(stayChecks({ ...a, available: true }), false);
  assert.equal(stayChecks({ ...a, guest: 'x' }), false);
  assert.equal(stayChecks({ verdict: a.verdict, receipt: a.receipt }), false);
  assert.equal(stayChecks({ ...a, receipt: { ...a.receipt, receiptHash: 'f'.repeat(64) } }), false);
  assert.equal(stayChecks(reseal(a, { guest: 'Someone' })), false);
  const flipped = reseal(a, { available: true });
  assert.equal(stayChecks({ ...flipped, available: true }), true);   // well formed: only the client's audit can say it is wrong
  assert.equal(stayChecks(reseal({ ...a, available: 'no' }, { available: 'no' })), false);
  assert.equal(stayChecks(reseal(a, { calendar: 'x' })), false);
  assert.equal(stayChecks(reseal(a, { calendar: 'A'.repeat(64) })), false);
  assert.equal(stayChecks(reseal(a, { checkout: '2026-06-21' })), false);
  assert.equal(stayChecks(reseal(a, { cabin: 'Yurt' })), false);
  const { receiptHash, ...core } = a.receipt;
  const { calendar, ...noCal } = core;
  assert.equal(stayChecks({ ...a, receipt: { ...noCal, receiptHash: hashOf(noCal) } }), false);
});

test('auditStay: the client re-runs an answer on its own calendar', () => {
  const a = stayOf(CAL, { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23' });
  assert.equal(auditStay(CAL, a), true);
  assert.equal(auditStay(CAL.map((r) => ({ ...r, guest: 'anyone' })), a), true);
  const lie = reseal(a, { available: true });
  assert.equal(auditStay(CAL, { ...lie, available: true }), false);
  assert.equal(auditStay(CAL.slice(1), a), false);
  assert.equal(auditStay(CAL, { ...a, available: true }), false);
  assert.equal(auditStay(CAL, null), false);
  assert.equal(auditStay(null, stayOf(null, { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23' })), true);
});

test('guardOf: the feeds merged by the engine, every clash named by cabin, channels and dates', () => {
  const g1 = guardOf({ feeds: [AIR, BOOK, DIRECT] });
  assert.equal(g1.verdict, 'VERIFIED');
  assert.equal(g1.bookings, 3);
  assert.deepEqual(g1.clashes, [{ cabin: 'yurt', a: { channel: 'airbnb', checkin: '2026-07-15', checkout: '2026-07-18' }, b: { channel: 'booking', checkin: '2026-07-17', checkout: '2026-07-20' } }]);
  const core = { feeds: digestOf([AIR, BOOK, DIRECT]), bookings: 3, clashes: g1.clashes };
  assert.deepEqual(g1.receipt, { ...core, receiptHash: hashOf(core) });
  assert.ok(!JSON.stringify(g1).includes('@'), "nothing of a feed's text comes back");
  assert.deepEqual(Object.keys(g1), ['verdict', 'bookings', 'clashes', 'receipt']);
  assert.deepEqual([guardOf({ feeds: [AIR, DIRECT] }).bookings, guardOf({ feeds: [AIR, DIRECT] }).clashes], [2, []]);
  assert.deepEqual([guardOf({ feeds: [AIR, SAME] }).bookings, guardOf({ feeds: [AIR, SAME] }).clashes], [1, []]);
  const g3 = guardOf({ feeds: [{ channel: 'airbnb', cabin: 'yurt', ics: 'BEGIN:VEVENT\r\nDTSTART:2026\r\nnot a calendar at all' }, { channel: '??', cabin: '', ics: '' }] });
  assert.deepEqual([g3.verdict, g3.bookings, g3.clashes], ['VERIFIED', 0, []]);
  assert.equal(guardOf({ feeds: [{ ...AIR, extra: 1 }] }).receipt.feeds, digestOf([AIR]));
  assert.notEqual(guardOf({ feeds: [BOOK, AIR] }).receipt.feeds, guardOf({ feeds: [AIR, BOOK] }).receipt.feeds);
});

test('guardOf: anything but channel feeds is an abstention, never a throw', () => {
  const why = (x) => guardOf(x).why;
  const many = 'guard takes { feeds: [{ channel, cabin, ics }] }, one to 8';
  const bad = 'a feed is { channel, cabin, ics } in short words, its iCal at most 16384 characters';
  for (const x of [null, 5, {}, { feeds: 'x' }, { feeds: [] }, { feeds: Array(9).fill(AIR) }]) assert.equal(why(x), many);
  assert.equal(guardOf({ feeds: Array(8).fill(AIR) }).verdict, 'VERIFIED');
  for (const f of [null, 5, { ...AIR, ics: 5 }, { ...AIR, ics: 'x'.repeat(16385) }, { ...AIR, channel: 5 }, { ...AIR, channel: 'air bnb' }, { ...AIR, channel: 'a'.repeat(33) }, { ...AIR, cabin: null }, { ...AIR, cabin: 'y/1' }, { ...AIR, cabin: 'c'.repeat(33) }]) assert.equal(why({ feeds: [f] }), bad);
  for (const f of [{ ...AIR, ics: 'x'.repeat(16384) }, { ...AIR, channel: 'a'.repeat(32), cabin: 'c'.repeat(32) }, { ...AIR, channel: '', cabin: 'Yurt_1?' }]) assert.equal(guardOf({ feeds: [f] }).verdict, 'VERIFIED');
  assert.deepEqual(Object.keys(guardOf(null)), ['verdict', 'why']);
});

test("guardChecks: what any asker can check: the receipt holds, the answer is the receipt's, and it says nothing else", () => {
  const g1 = guardOf({ feeds: [AIR, BOOK, DIRECT] });
  assert.equal(guardChecks(g1), true);
  assert.equal(guardChecks(guardOf({ feeds: [AIR, SAME] })), true);
  for (const x of [null, 5, {}, { receipt: 5 }]) assert.equal(guardChecks(x), false);
  assert.equal(guardChecks({ ...g1, clashes: [] }), false);
  assert.equal(guardChecks({ ...g1, bookings: 2 }), false);
  assert.equal(guardChecks({ ...g1, note: 'x' }), false);
  assert.equal(guardChecks({ verdict: g1.verdict, bookings: g1.bookings, receipt: g1.receipt }), false);
  assert.equal(guardChecks({ ...g1, receipt: { ...g1.receipt, receiptHash: '0'.repeat(64) } }), false);
  assert.equal(guardChecks(reseal(g1, { clashes: [] })), false);
  assert.equal(guardChecks(reseal(g1, { bookings: 9 })), false);
  assert.equal(guardChecks(reseal(g1, { feeds: [AIR] })), false);
  assert.equal(guardChecks(reseal(g1, { feeds: 'F'.repeat(64) })), false);
  assert.equal(guardChecks(reseal(g1, { extra: 1 })), false);
  const told = reseal({ ...g1, clashes: [], bookings: 2 }, { bookings: 2, clashes: [] });
  assert.equal(guardChecks(told), true);   // well formed: only an asker that kept its feeds can say it is wrong
});

test('guardChecksFor: an asker that kept its feeds re-runs the engine on them', () => {
  const check = guardChecksFor([[AIR, BOOK, DIRECT], [AIR, DIRECT], 'junk', [], [{ channel: 5 }]]);
  const g1 = guardOf({ feeds: [AIR, BOOK, DIRECT] }), g2 = guardOf({ feeds: [AIR, DIRECT] });
  assert.equal(check(g1), true);
  assert.equal(check(g2), true);
  assert.equal(check(guardOf({ feeds: [AIR, SAME] })), false);   // feeds this asker never sent
  const told = reseal({ ...g1, clashes: [], bookings: 2 }, { bookings: 2, clashes: [] });
  assert.equal(check(told), false);
  assert.equal(check(null), false);
  assert.equal(check({ ...g1, bookings: 4 }), false);
  for (const x of [null, 5, 'x', [[null]]]) assert.equal(guardChecksFor(x)(g1), false);
  assert.equal(guardChecksFor([[{ ...AIR, extra: 1 }, BOOK, DIRECT]])(g1), true);
});

test('wishwoodNode: the engine as a node of the foundation, asked and checked through it', async () => {
  const seed = (n) => new Uint8Array(32).fill(n);
  const [me, asker, founder] = await Promise.all([makeIdentity(seed(94)), makeIdentity(seed(91)), makeIdentity(seed(90))]);
  const clock = () => new Date('2026-10-27T12:00:00Z');
  const genesis = await meshGenesis(founder, [asker.id, me.id]);
  const { node, calendar } = await wishwoodNode({ identity: me, genesis, clock, budget: 100, bookings: DEMO });
  assert.equal(calendar.length, 10);
  assert.equal(node.name, 'wishwood');
  assert.deepEqual(node.card().skills, ['guard', 'stay']);
  const a = await createNode({ name: 'asker', identity: asker, genesis, clock, budget: 100, checks: { stay: stayChecks, guard: guardChecksFor([[AIR, BOOK]]) } });
  assert.ok((await a.pin(node.card())).ok);
  assert.ok((await node.pin(a.card())).ok);
  for (const [skill, input, want] of [['stay', { cabin: 'yurt', checkin: '2026-06-21', checkout: '2026-06-23' }, 'verified'], ['guard', { feeds: [AIR, BOOK] }, 'verified']]) {
    const q = await a.ask(skill, input);
    assert.ok(q.ok, q.why);
    const r = await node.hear(q.bytes);
    assert.equal(r.replies.length, 1);
    const back = await a.hear(r.replies[0].bytes);
    assert.equal(back.t, 'answer');
    assert.equal(back.outcome, want, JSON.stringify(back));
  }
  assert.equal(a.ledger().log.filter((x) => x.entry.type === 'value').length, 2);
  const lone = await wishwoodNode({ identity: me, clock, budget: 100 });
  assert.equal(lone.calendar.length, 0);
  const told = await wishwoodNode({ identity: me, clock, budget: 100, bookings: DEMO, checks: { stay: () => false } });
  assert.ok(told.node);
  assert.ok((await wishwoodNode({ identity: me, clock, budget: 100, checks: 5 })).node);
});
