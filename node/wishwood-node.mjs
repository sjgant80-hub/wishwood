// ════════════════════════════════════════════════════════════════
// node/wishwood-node.mjs — the Wishwood engine as a cell of the estate's one body: the booking engine's own gated kernel
// (kernel/reservations.mjs), offered on the estate's shared foundation (vendor/fall-kit-core, copied verbatim from
// fall-kit/core and pinned). Nothing here changes the live worker or the hub.
//
// Two skills:
//   stay    { cabin, checkin, checkout } → is the cabin free on this node's calendar? The calendar is the client's and
//           never leaves the node: the answer carries the cabin, the dates, the verdict and a digest of the calendar's
//           occupancy (cabin, dates and status of each booking: no guest, no id, no figure), so the client's own audit,
//           which holds the calendar, can re-run it, and the asker can check that it says nothing else.
//   guard   { feeds: [{ channel, cabin, ics }] } → the double-booking guard on the asker's own channel feeds: the feeds
//           merged by the engine, and every clash named by cabin, channels and dates. The receipt carries a digest of the
//           feeds, not the feeds: an iCal UID is shaped like an email address, and nothing of a feed's text need come
//           back. The asker, which keeps what it sent, re-runs the engine on it and checks (guardChecksFor).
//
//   calendarOf(bookings)        the engine's canonical, merged calendar of a list of bookings
//   occupancyDigest(calendar)   the digest of what a calendar says about occupancy, and nothing else
//   stayOf(calendar, input)     the stay answer, pure;  stayChecks(answer) what an asker can check of it
//   auditStay(calendar, answer) the client's audit: the answer re-run on the client's own calendar
//   guardOf(input)              the guard answer, pure; guardChecks(answer) what any asker can check of it;
//   guardChecksFor(feedSets)    the check of an asker that keeps the feeds it sent: the engine re-run on them
//   wishwoodNode(opts)          the node
// Pure and total: junk in is an abstention or false, never a throw.
// Powered by the Konomi architecture, created by Thomas Frumkin.
// ════════════════════════════════════════════════════════════════
import { createNode, digestOf, receiptHolds } from '../vendor/fall-kit-core/node.mjs';
import { hex } from '../vendor/fall-kit-core/identity.mjs';
import { sha256 } from '../vendor/fall-kit-core/vendor/light/sha256.mjs';
import { parseIcal, canonicalReservation, mergeChannels, isAvailable } from '../kernel/reservations.mjs';

export const NAME = 'wishwood';
export const MAX_FEEDS = 8, MAX_ICS = 16384, MAX_NIGHTS = 60;
export const STAY_RECEIPT = Object.freeze(['available', 'cabin', 'calendar', 'checkin', 'checkout', 'receiptHash']);
export const GUARD_RECEIPT = Object.freeze(['bookings', 'clashes', 'feeds', 'receiptHash']);
const DATE = /^\d{4}-\d{2}-\d{2}$/, WORD = /^[a-z0-9_?-]{0,32}$/i;
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const hashOf = (core) => hex(sha256(new TextEncoder().encode(JSON.stringify(core))));
function realDate(s) {
  if (typeof s !== 'string') return false;
  if (!DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function calendarOf(bookings) {
  return mergeChannels((Array.isArray(bookings) ? bookings : []).map((b) => canonicalReservation(b, {}))).calendar;
}

export function occupancyDigest(calendar) {
  return digestOf((Array.isArray(calendar) ? calendar : []).filter(isObj).map((r) => [String(r.cabin), String(r.checkin), String(r.checkout), String(r.status)]));
}

/** a stay question, or why it is not one */
function stayInput(input) {
  if (!isObj(input)) return 'stay takes { cabin, checkin, checkout }';
  const { cabin, checkin, checkout } = input;
  if (typeof cabin !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(cabin)) return 'a cabin is a lowercase name';
  if (!realDate(checkin) || !realDate(checkout)) return 'the dates are real dates, YYYY-MM-DD';
  const n = (Date.parse(checkout) - Date.parse(checkin)) / 86400000;
  if (n < 1 || n > MAX_NIGHTS) return 'a stay is 1 to ' + MAX_NIGHTS + ' nights';
  return '';
}

export function stayOf(calendar, input) {
  const why = stayInput(input);
  if (why) return { verdict: 'ABSTAIN', why };
  const available = isAvailable(calendar, input.cabin, input.checkin, input.checkout);
  const core = { cabin: input.cabin, checkin: input.checkin, checkout: input.checkout, available, calendar: occupancyDigest(calendar) };
  return { verdict: 'VERIFIED', available, receipt: { ...core, receiptHash: hashOf(core) } };
}

export function stayChecks(answer) {
  if (!receiptHolds(answer)) return false;
  const r = answer.receipt;
  return JSON.stringify(Object.keys(r).sort()) === JSON.stringify(STAY_RECEIPT) && JSON.stringify(Object.keys(answer).sort()) === '["available","receipt","verdict"]'
    && answer.available === r.available && typeof r.available === 'boolean' && stayInput(r) === '' && /^[0-9a-f]{64}$/.test(r.calendar);
}

export function auditStay(calendar, answer) {
  if (!stayChecks(answer)) return false;
  const again = stayOf(calendar, answer.receipt);
  return again.verdict === 'VERIFIED' && again.receipt.receiptHash === answer.receipt.receiptHash;
}

/** the feeds of a guard question, normalised, or why they are not */
function feedsOf(input) {
  const fs = isObj(input) ? input.feeds : null;
  if (!Array.isArray(fs) || fs.length < 1 || fs.length > MAX_FEEDS) return { why: 'guard takes { feeds: [{ channel, cabin, ics }] }, one to ' + MAX_FEEDS };
  const out = [];
  for (const f of fs) {
    if (!isObj(f) || typeof f.ics !== 'string' || f.ics.length > MAX_ICS || typeof f.channel !== 'string' || !WORD.test(f.channel) || typeof f.cabin !== 'string' || !WORD.test(f.cabin)) return { why: 'a feed is { channel, cabin, ics } in short words, its iCal at most ' + MAX_ICS + ' characters' };
    out.push({ channel: f.channel, cabin: f.cabin, ics: f.ics });
  }
  return { feeds: out };
}
const stay = (r) => ({ channel: r.channel, checkin: r.checkin, checkout: r.checkout });

export function guardOf(input) {
  const f = feedsOf(input);
  if (f.why) return { verdict: 'ABSTAIN', why: f.why };
  const reservations = f.feeds.flatMap((x) => parseIcal(x.ics).map((ev) => canonicalReservation(ev, { channel: x.channel, cabin: x.cabin })));
  const { calendar, conflicts } = mergeChannels(reservations);
  const clashes = conflicts.map((c) => ({ cabin: c.cabin, a: stay(c.a), b: stay(c.b) }));
  const core = { feeds: digestOf(f.feeds), bookings: calendar.length, clashes };
  return { verdict: 'VERIFIED', bookings: core.bookings, clashes, receipt: { ...core, receiptHash: hashOf(core) } };
}

export function guardChecks(answer) {
  if (!receiptHolds(answer)) return false;
  const r = answer.receipt;
  return JSON.stringify(Object.keys(r).sort()) === JSON.stringify(GUARD_RECEIPT) && JSON.stringify(Object.keys(answer).sort()) === '["bookings","clashes","receipt","verdict"]'
    && answer.bookings === r.bookings && JSON.stringify(answer.clashes) === JSON.stringify(r.clashes) && /^[0-9a-f]{64}$/.test(r.feeds);
}

export function guardChecksFor(feedSets) {
  const sent = new Map();
  for (const fs of Array.isArray(feedSets) ? feedSets : []) {
    const f = feedsOf({ feeds: fs });
    if (!f.why) sent.set(digestOf(f.feeds), f.feeds);
  }
  return (answer) => {
    if (!guardChecks(answer) || !sent.has(answer.receipt.feeds)) return false;
    return guardOf({ feeds: sent.get(answer.receipt.feeds) }).receipt.receiptHash === answer.receipt.receiptHash;
  };
}

/** { identity, genesis, clock, budget, bookings (the client's calendar, as the engine reads it), checks } → { node } */
export async function wishwoodNode({ identity, genesis, clock, budget, bookings = [], checks = {} } = {}) {
  const calendar = calendarOf(bookings);
  const skills = { stay: async (input) => stayOf(calendar, input), guard: async (input) => guardOf(input) };
  const node = await createNode({ name: NAME, identity, skills, checks: { stay: stayChecks, guard: guardChecks, ...(isObj(checks) ? checks : {}) }, genesis, clock, budget });
  return { node, calendar };
}
