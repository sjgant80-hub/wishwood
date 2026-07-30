// reservations.test.mjs — the Wishwood domain, pinned. Characterization + boundary,
// plus the killer property: a cross-channel double-booking is caught.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  icalDateToISO, isoToIcalDate, nights, parseIcal, occupancy, normalizeChannel,
  canonicalReservation, overlaps, mergeChannels, isAvailable, toIcalEvent, buildIcal,
} from '../kernel/reservations.mjs';

const ICS = (uid, s, e, sum) => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;VALUE=DATE:${s}\r\nDTEND;VALUE=DATE:${e}\r\nSUMMARY:${sum}\r\nEND:VEVENT`;
const CAL = (...evs) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${evs.join('\r\n')}\r\nEND:VCALENDAR`;

test('icalDateToISO converts and rejects garbage', () => {
  assert.equal(icalDateToISO('20260715'), '2026-07-15');
  assert.equal(icalDateToISO('2026-07-15'), null);
  assert.equal(icalDateToISO('nope'), null);
  assert.equal(icalDateToISO(null), null);
});
test('isoToIcalDate strips dashes, total on garbage', () => {
  assert.equal(isoToIcalDate('2026-07-15'), '20260715');
  assert.equal(isoToIcalDate(null), '');
});
test('nights counts whole nights and is total', () => {
  assert.equal(nights('2026-07-15', '2026-07-18'), 3);
  assert.equal(nights('2026-07-15', '2026-07-15'), 0);
  assert.equal(nights('garbage', '2026-07-18'), 0);
});

test('parseIcal extracts VEVENTs and is total on garbage', () => {
  const evs = parseIcal(CAL(ICS('a@airbnb', '20260715', '20260718', 'Reserved'), ICS('b@bk', '20260801', '20260803', 'Bob Smith')));
  assert.equal(evs.length, 2);
  assert.equal(evs[0].checkin, '2026-07-15');
  assert.equal(evs[0].checkout, '2026-07-18');
  assert.equal(evs[1].summary, 'Bob Smith');
  assert.deepEqual(parseIcal('not an ical at all'), []);
  assert.deepEqual(parseIcal(null), []);
  assert.deepEqual(parseIcal('BEGIN:VEVENT\r\nSUMMARY:no dates\r\nEND:VEVENT'), []);  // no dates => skipped
});

test('parseIcal skips an event missing either date (both guards live)', () => {
  assert.deepEqual(parseIcal(CAL('BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20260715\r\nEND:VEVENT')), []);  // no DTEND
  assert.deepEqual(parseIcal(CAL('BEGIN:VEVENT\r\nDTEND;VALUE=DATE:20260718\r\nEND:VEVENT')), []);    // no DTSTART
});

test('occupancy reads adults/children/infants, NoBeds `guests` = adults', () => {
  assert.deepEqual(occupancy({ guests: 2, childrens: 2, infants: 1 }), { adults: 2, children: 2, infants: 1, total: 5 });
  assert.deepEqual(occupancy({ adults: 3 }), { adults: 3, children: 0, infants: 0, total: 3 });
  assert.deepEqual(occupancy({}), { adults: 0, children: 0, infants: 0, total: 0 });
  assert.deepEqual(occupancy({ adults: -5 }), { adults: 0, children: 0, infants: 0, total: 0 });   // negative => 0
  assert.deepEqual(occupancy(null), { adults: 0, children: 0, infants: 0, total: 0 });              // total on null
});

test('normalizeChannel canonicalizes and unknowns fail to "unknown"', () => {
  assert.equal(normalizeChannel('Airbnb'), 'airbnb');
  assert.equal(normalizeChannel('Booking.com'), 'booking');
  assert.equal(normalizeChannel('direct'), 'direct');
  assert.equal(normalizeChannel('MySpace'), 'unknown');
  assert.equal(normalizeChannel(null), 'unknown');
});

test('canonicalReservation converges all three ingest shapes onto one shape', () => {
  const fromIcal = canonicalReservation({ uid: 'x@airbnb', summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'Airbnb', cabin: 'yurt' });
  assert.equal(fromIcal.channel, 'airbnb'); assert.equal(fromIcal.cabin, 'yurt');
  assert.equal(fromIcal.guest, 'Reserved'); assert.equal(fromIcal.nights, 3); assert.equal(fromIcal.occupancy.total, 0);
  const fromNobeds = canonicalReservation({ name: 'Alice Green', guests: 2, childrens: 2, checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'booking', cabin: 'yurt' });
  assert.equal(fromNobeds.guest, 'Alice Green'); assert.equal(fromNobeds.occupancy.total, 4);
  assert.equal(fromIcal.id, 'x@airbnb');            // id falls back to the uid
  assert.equal(fromIcal.source, 'airbnb');          // source falls back to the channel
  const direct = canonicalReservation({ id: 'd1', guest: 'Bob', checkin: '2026-08-01', checkout: '2026-08-03', revenue: 270, adults: 2, source: 'stripe' }, { channel: 'direct', cabin: 'fern' });
  assert.equal(direct.revenue, 270); assert.equal(direct.status, 'confirmed');
  assert.equal(direct.id, 'd1'); assert.equal(direct.source, 'stripe');   // explicit id + source win
});
test('canonicalReservation is total: garbage dates => null, never throws', () => {
  const r = canonicalReservation({ checkin: 'bad', checkout: 'worse' }, {});
  assert.equal(r.checkin, null); assert.equal(r.nights, 0); assert.equal(r.cabin, 'unknown');
  const z = canonicalReservation(null, {});                 // null raw => a well-formed default, no throw
  assert.equal(z.cabin, 'unknown'); assert.equal(z.occupancy.total, 0); assert.equal(z.guest, 'External booking');
  assert.equal(canonicalReservation({ revenue: NaN, checkin: '2026-08-01', checkout: '2026-08-03' }, { cabin: 'yurt' }).revenue, 0);  // NaN revenue => 0
});

test('overlaps: half-open intervals, same cabin only, cancelled ignored', () => {
  const A = { cabin: 'yurt', checkin: '2026-07-15', checkout: '2026-07-18', status: 'confirmed' };
  assert.equal(overlaps(A, { cabin: 'yurt', checkin: '2026-07-17', checkout: '2026-07-20', status: 'confirmed' }), true);
  assert.equal(overlaps(A, { cabin: 'yurt', checkin: '2026-07-18', checkout: '2026-07-20', status: 'confirmed' }), false); // same-day turnover (a ends when b starts)
  assert.equal(overlaps(A, { cabin: 'yurt', checkin: '2026-07-12', checkout: '2026-07-15', status: 'confirmed' }), false); // same-day turnover (b ends when a starts)
  assert.equal(overlaps(A, { cabin: 'fern', checkin: '2026-07-16', checkout: '2026-07-19', status: 'confirmed' }), false); // other cabin
  assert.equal(overlaps(A, { cabin: 'yurt', checkin: '2026-07-16', checkout: '2026-07-19', status: 'cancelled' }), false); // cancelled
});
test('overlaps is total: null args and missing dates return false, never throw', () => {
  const A = { cabin: 'yurt', checkin: '2026-07-15', checkout: '2026-07-18', status: 'confirmed' };
  assert.equal(overlaps(null, A), false);
  assert.equal(overlaps(A, null), false);
  assert.equal(overlaps(A, { cabin: 'yurt', checkout: '2026-07-19', status: 'confirmed' }), false);  // no checkin
  assert.equal(overlaps(A, { cabin: 'yurt', checkin: '2026-07-16', status: 'confirmed' }), false);   // no checkout
  assert.equal(overlaps({ cabin: 'yurt', checkout: '2026-07-18', status: 'confirmed' }, A), false);  // a has no checkin
});

test('mergeChannels: a booking synced from two channels collapses to one (richer kept)', () => {
  const airbnb = canonicalReservation({ summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'airbnb', cabin: 'yurt' });
  const nobeds = canonicalReservation({ name: 'Alice Green', guests: 2, childrens: 2, checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'booking', cabin: 'yurt' });
  const { calendar, conflicts } = mergeChannels([airbnb, nobeds]);
  assert.equal(calendar.length, 1);                 // same cabin+dates => one booking
  assert.equal(calendar[0].guest, 'Alice Green');   // the richer copy won
  assert.equal(conflicts.length, 0);
});

test('mergeChannels: a real guest name beats an "External booking" placeholder', () => {
  // both otherwise identical (occ 0, rev 0) — the name bonus is the sole decider,
  // so this kills the `!== External booking` flip in the richness score
  const ext = canonicalReservation({ summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'airbnb', cabin: 'yurt' });
  ext.guest = 'External booking';                   // force the placeholder
  const named = canonicalReservation({ name: 'Priya', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'nobeds', cabin: 'yurt' });
  assert.equal(mergeChannels([ext, named]).calendar[0].guest, 'Priya');
});
test('mergeChannels: between two copies of one booking, the one with revenue wins', () => {
  const bare = canonicalReservation({ id: 's1', summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18', revenue: 0 }, { channel: 'airbnb', cabin: 'yurt' });
  const paid = canonicalReservation({ id: 's1', summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18', revenue: 270 }, { channel: 'direct', cabin: 'yurt' });
  assert.equal(mergeChannels([bare, paid]).calendar[0].revenue, 270);   // kills the `revenue > 0` bonus flip
});

test('mergeChannels: two feeds sharing a UID/id collapse to one booking', () => {
  const a = canonicalReservation({ id: 'shared-1', summary: 'Reserved', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'airbnb', cabin: 'yurt' });
  const b = canonicalReservation({ id: 'shared-1', name: 'Alice', guests: 2, checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'nobeds', cabin: 'yurt' });
  const { calendar } = mergeChannels([a, b]);
  assert.equal(calendar.length, 1);                 // same id => one booking (kills the id-dedup flip)
});
test('mergeChannels: same dates on DIFFERENT cabins are NOT merged', () => {
  const a = canonicalReservation({ name: 'Alice', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'direct', cabin: 'yurt' });
  const b = canonicalReservation({ name: 'Bob', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'direct', cabin: 'fern' });
  const { calendar, conflicts } = mergeChannels([a, b]);
  assert.equal(calendar.length, 2);                 // different cabin => two bookings (kills the &&->|| flip)
  assert.equal(conflicts.length, 0);                // ...and no conflict (different cabins)
});

test('mergeChannels: THE KILLER — a cross-channel double-booking is caught', () => {
  const alice = canonicalReservation({ name: 'Alice', checkin: '2026-07-15', checkout: '2026-07-18', adults: 2 }, { channel: 'airbnb', cabin: 'yurt' });
  const bob = canonicalReservation({ name: 'Bob', checkin: '2026-07-17', checkout: '2026-07-20', adults: 2 }, { channel: 'booking', cabin: 'yurt' });
  const { calendar, conflicts } = mergeChannels([alice, bob]);
  assert.equal(calendar.length, 2);                 // different guests => two bookings
  assert.equal(conflicts.length, 1);                // ...that overlap => a conflict
  assert.equal(conflicts[0].cabin, 'yurt');
});

test('mergeChannels drops cancelled + malformed, sorts by check-in', () => {
  const { calendar } = mergeChannels([
    canonicalReservation({ name: 'Late', checkin: '2026-09-01', checkout: '2026-09-03' }, { channel: 'direct', cabin: 'fern' }),
    canonicalReservation({ name: 'Early', checkin: '2026-08-01', checkout: '2026-08-03' }, { channel: 'direct', cabin: 'fern' }),
    canonicalReservation({ name: 'Gone', checkin: '2026-08-10', checkout: '2026-08-12', status: 'cancelled' }, { channel: 'airbnb', cabin: 'fern' }),
    null,
  ]);
  assert.deepEqual(calendar.map(r => r.guest), ['Early', 'Late']);
});

test('isAvailable respects confirmed overlaps', () => {
  const cal = mergeChannels([canonicalReservation({ name: 'A', checkin: '2026-07-15', checkout: '2026-07-18' }, { channel: 'direct', cabin: 'yurt' })]).calendar;
  assert.equal(isAvailable(cal, 'yurt', '2026-07-16', '2026-07-19'), false);
  assert.equal(isAvailable(cal, 'yurt', '2026-07-18', '2026-07-20'), true);   // same-day turnover ok
  assert.equal(isAvailable(cal, 'fern', '2026-07-16', '2026-07-19'), true);
});

test('buildIcal round-trips through parseIcal', () => {
  const b = { id: 'd1', guest: 'Bob', channel: 'direct', checkin: '2026-08-01', checkout: '2026-08-03', status: 'confirmed' };
  const ics = buildIcal('The Yurt', [b]);
  assert.match(toIcalEvent(b), /SUMMARY:Bob · direct/);
  const back = parseIcal(ics);
  assert.equal(back.length, 1);
  assert.equal(back[0].checkin, '2026-08-01');
  assert.equal(back[0].checkout, '2026-08-03');
});
