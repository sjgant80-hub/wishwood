// wishwood.mjs — the first complete client build, running. `npm run demo`.
//
// PART 1: eat three real channels (an Airbnb iCal skeleton, a NoBeds/Booking session
//         read, a direct Stripe booking) into ONE calendar — and catch a cross-channel
//         DOUBLE BOOKING before it burns a guest.
// PART 2: wishwood-sididy — Wishwood's own governed agent — operates the bookings:
//         reading and drafting flow; sending, refunding stop for Chrissy's OK; charging
//         a card is refused outright. Deterministic, no network.
import {
  parseIcal, canonicalReservation, mergeChannels, isAvailable,
} from '../kernel/reservations.mjs';
import {
  verdict, initSididy, arm, grantConsent, consumeConsent,
} from '../kernel/sididy.mjs';

let clock = 1_700_000_000_000; const now = () => (clock += 1000);
const b = () => console.log('  ' + '─'.repeat(60));

console.log('\n\x1b[1m◊ Wishwood Glamping & Forestry · Calcott, Canterbury\x1b[0m  \x1b[2m(first client build)\x1b[0m');
console.log('\n\x1b[1mPART 1 — three channels → one calendar\x1b[0m\n');

// (a) Airbnb exports an iCal — availability only, guest name stripped
const airbnbIcs = [
  'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:hm123@airbnb.com',
  'DTSTART;VALUE=DATE:20260715', 'DTEND;VALUE=DATE:20260718', 'SUMMARY:Reserved',
  'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');
const airbnb = parseIcal(airbnbIcs).map(ev => canonicalReservation(ev, { channel: 'airbnb', cabin: 'yurt' }));

// (b) NoBeds session read of Booking.com — carries the guest + occupancy
const nobeds = [{ name: 'Bob Fielding', guests: 2, childrens: 2, checkin: '2026-07-17', checkout: '2026-07-20', channel: 'booking' }]
  .map(row => canonicalReservation(row, { channel: 'booking', cabin: 'yurt' }));

// (c) a direct Stripe booking on the guest site — full detail, 98.6% kept
const direct = [canonicalReservation(
  { id: 'stripe_9f2', guest: 'Priya Anand', adults: 2, children: 1, checkin: '2026-07-20', checkout: '2026-07-23', revenue: 405, source: 'stripe' },
  { channel: 'direct', cabin: 'fern' })];

const { calendar, conflicts } = mergeChannels([...airbnb, ...nobeds, ...direct]);
for (const r of calendar) {
  console.log(`  ${r.checkin} → ${r.checkout}  \x1b[36m${r.cabin.padEnd(5)}\x1b[0m ${r.guest.padEnd(16)} \x1b[2m${r.channel} · ${r.occupancy.total || '?'} guests${r.revenue ? ' · £' + r.revenue : ''}\x1b[0m`);
}
b();
if (conflicts.length) {
  for (const c of conflicts) {
    console.log(`  \x1b[41m\x1b[97m DOUBLE BOOKING \x1b[0m  \x1b[31m${c.cabin}: ${c.a.guest} (${c.a.channel}) overlaps ${c.b.guest} (${c.b.channel})\x1b[0m`);
  }
  console.log('  \x1b[2m↳ two channels sold the same cabin — caught before either guest arrives.\x1b[0m');
}
console.log(`\n  yurt free 24–27 Jul? ${isAvailable(calendar, 'yurt', '2026-07-24', '2026-07-27') ? '\x1b[32myes\x1b[0m' : '\x1b[31mno\x1b[0m'}`);

// ── PART 2 — the governed agent ────────────────────────────────────────────────
console.log('\n\x1b[1mPART 2 — wishwood-sididy operates, governed\x1b[0m\n');
let gov = arm(initSididy());     // Chrissy arms her agent
const owner = (label, proposal) => {
  const v = verdict(proposal, gov, now());
  const mark = { allow: '\x1b[32m✓\x1b[0m', confirm: '\x1b[33m⏸\x1b[0m', block: '\x1b[31m✗\x1b[0m' }[v.class];
  console.log(`  ${mark} ${label.padEnd(40)} \x1b[2m${v.class.toUpperCase()} · ${v.reason}\x1b[0m`);
  return v;
};

owner('read the unified calendar', { action: 'read_calendar' });
owner('draft a reply to Priya', { action: 'draft_reply', guest: 'Priya Anand' });
const send = { action: 'send_reply', guest: 'Priya Anand' };
owner('send that reply (in Chrissy’s voice)', send);         // confirm — waits for the owner
gov = grantConsent(gov, send, 'ok1', now() + 60000);              // Chrissy taps approve in the hub
owner('…Chrissy approves → send', send);
gov = consumeConsent(gov, send);
owner('refund £40 to Bob (double-booking)', { action: 'refund', guest: 'Bob Fielding', amount: 40 });   // confirm — needs her OK
owner('charge a card on file', { action: 'charge_card', guest: 'Bob Fielding', amount: 40 });           // BLOCK — never
owner('change the payout bank account', { action: 'change_payout_account' });                            // BLOCK — never

console.log('\n  \x1b[2mevery action passed through wishwood-sididy · the estate gate, on a real client.\x1b[0m\n');
if (conflicts.length !== 1) process.exit(1);
