// reservations.mjs — the Wishwood domain, EATEN from the engine and made pure + total.
//
// Ported from wishwood/worker.js (parseIcal / bookingToIcalEvent / the booking model)
// and the wishwoodsididy NoBeds adapter (three ingest shapes → one canonical
// Reservation). This is the client's real gold, now proof-of-play-gated: an Airbnb
// iCal skeleton, a NoBeds session paste, and a direct Stripe booking all normalize to
// ONE Reservation, and merging the channels catches a cross-channel DOUBLE BOOKING
// before it burns a guest. Every function is total — a hostile/garbage feed can never
// throw the engine (a bad iCal must degrade to "no bookings", never a crash).

// ── dates: iCal DATE (YYYYMMDD) <-> ISO (YYYY-MM-DD), night count ──────────────
export function icalDateToISO(s) {
  if (typeof s !== 'string' || !/^\d{8}$/.test(s)) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}
export function isoToIcalDate(s) {
  return (typeof s === 'string') ? s.replace(/-/g, '') : '';
}
// whole nights between two ISO dates; 0 on anything malformed (never NaN/negative surprise)
export function nights(checkin, checkout) {
  const a = Date.parse(checkin + 'T00:00:00Z'), b = Date.parse(checkout + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

// ── parseIcal — RFC 5545 VEVENT extraction. TOTAL: garbage in → [] out. ────────
export function parseIcal(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  const blocks = text.split('BEGIN:VEVENT');
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i];
    const start = b.match(/DTSTART(?:;VALUE=DATE)?:(\d{8})/);
    const end = b.match(/DTEND(?:;VALUE=DATE)?:(\d{8})/);
    if (!start || !end) continue;                       // an event with no dates is not a booking
    const uid = b.match(/UID:([^\r\n]+)/);
    const summary = b.match(/SUMMARY:([^\r\n]+)/);
    out.push({
      uid: uid ? uid[1].trim() : '',
      summary: summary ? summary[1].trim() : '',
      checkin: icalDateToISO(start[1]),
      checkout: icalDateToISO(end[1]),
    });
  }
  return out;
}

// ── occupancy — adults + children + infants, from whatever a channel supplies ──
export function occupancy(rawArg = {}) {
  const raw = (rawArg && typeof rawArg === 'object') ? rawArg : {};   // total on null/garbage
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? Math.floor(v) : 0;
  const adults = n(raw.adults != null ? raw.adults : raw.guests);   // NoBeds `guests` = adults
  const children = n(raw.children != null ? raw.children : raw.childrens);
  const infants = n(raw.infants);
  return { adults, children, infants, total: adults + children + infants };
}

const CHANNELS = new Set(['airbnb', 'booking', 'pitchup', 'direct', 'facebook', 'instagram', 'tripadvisor', 'glamping_hub', 'heycamping', 'nobeds']);
export function normalizeChannel(c) {
  const s = String(c || '').toLowerCase().replace(/\s|\.com$/g, '');
  return CHANNELS.has(s) ? s : 'unknown';
}

// ── canonicalReservation — the convergence point for all three ingest shapes ───
// `raw` may be an iCal event, a NoBeds paste row, or a direct booking. `ctx` carries
// the channel + cabin the feed came from. Output is ONE canonical shape, total.
export function canonicalReservation(raw = {}, ctx = {}) {
  // total against hostile inputs (null, a toxic getter): read every field defensively
  const g = (o, k) => { try { const v = o == null ? undefined : o[k]; return v; } catch (e) { return undefined; } };
  const r = (raw && typeof raw === 'object') ? raw : {};
  const c = (ctx && typeof ctx === 'object') ? ctx : {};
  const channel = normalizeChannel(g(c, 'channel') || g(r, 'channel'));
  const cabin = String(g(c, 'cabin') || g(r, 'cabin') || '').toLowerCase() || 'unknown';
  const rCheckin = g(r, 'checkin'), rCheckout = g(r, 'checkout');
  const checkin = /^\d{4}-\d{2}-\d{2}$/.test(rCheckin) ? rCheckin : null;
  const checkout = /^\d{4}-\d{2}-\d{2}$/.test(rCheckout) ? rCheckout : null;
  const occ = occupancy(r);
  const guest = String(g(r, 'guest') || g(r, 'name') || g(r, 'summary') || '').trim() || 'External booking';
  const rStatus = g(r, 'status');
  const status = ['confirmed', 'cancelled', 'pending', 'blocked'].includes(rStatus) ? rStatus : 'confirmed';
  const rRev = g(r, 'revenue');
  return {
    id: String(g(r, 'id') || g(r, 'uid') || `${channel}:${cabin}:${checkin || '?'}`),
    cabin, channel, guest,
    checkin, checkout,
    nights: (checkin && checkout) ? nights(checkin, checkout) : 0,
    occupancy: occ, status,
    revenue: (typeof rRev === 'number' && Number.isFinite(rRev)) ? rRev : 0,
    source: g(c, 'source') || g(r, 'source') || channel,
  };
}

// ── overlap — two reservations collide if same cabin and their date ranges cross ─
// (check-in day of one before check-out day of the other, both ways — the standard
// half-open interval test, so a same-day checkout/checkin is NOT an overlap).
export function overlaps(a, b) {
  if (!a || !b || a.cabin !== b.cabin) return false;
  if (!a.checkin || !a.checkout || !b.checkin || !b.checkout) return false;
  if (a.status === 'cancelled' || b.status === 'cancelled') return false;
  return a.checkin < b.checkout && b.checkin < a.checkout;
}

// same underlying booking synced from two channels? (same cabin+dates, or shared uid)
function sameBooking(a, b) {
  if (a.id && a.id === b.id) return true;
  return a.cabin === b.cabin && a.checkin === b.checkin && a.checkout === b.checkout &&
         a.checkin != null && a.status !== 'cancelled' && b.status !== 'cancelled';
}
// when two feeds describe the same booking, keep the one carrying more information
function richer(a, b) {
  const score = (x) => x.occupancy.total * 4 + (x.guest !== 'External booking' ? 2 : 0) + (x.revenue > 0 ? 1 : 0);
  return score(b) > score(a) ? b : a;
}

// ── mergeChannels — the unified calendar + the double-booking alarm ────────────
// Fold many channel feeds into { calendar, conflicts }: channel-duplicates collapse
// to one reservation (the richer copy); genuinely different guests on the same cabin
// and overlapping dates surface as a CONFLICT — the thing that ruins a host's month.
export function mergeChannels(reservations = []) {
  const list = (Array.isArray(reservations) ? reservations : [])
    .filter(r => r && r.checkin && r.checkout && r.status !== 'cancelled');
  const calendar = [];
  for (const r of list) {
    const dupIdx = calendar.findIndex(c => sameBooking(c, r));
    if (dupIdx !== -1) { calendar[dupIdx] = richer(calendar[dupIdx], r); continue; }
    calendar.push(r);
  }
  const conflicts = [];
  for (let i = 0; i < calendar.length; i++) {
    for (let j = i + 1; j < calendar.length; j++) {
      if (overlaps(calendar[i], calendar[j])) conflicts.push({ cabin: calendar[i].cabin, a: calendar[i], b: calendar[j] });
    }
  }
  calendar.sort((x, y) => (x.checkin < y.checkin ? -1 : x.checkin > y.checkin ? 1 : 0));
  return { calendar, conflicts };
}

// ── availability — is a cabin free for a proposed stay? (no confirmed overlap) ──
export function isAvailable(calendar, cabin, checkin, checkout) {
  const probe = { cabin: String(cabin || '').toLowerCase(), checkin, checkout, status: 'confirmed' };
  return !(Array.isArray(calendar) ? calendar : []).some(r => overlaps(r, probe));
}

// ── buildIcal — export our calendar back out (RFC 5545), for OTAs to import ─────
export function toIcalEvent(b) {
  return [
    'BEGIN:VEVENT',
    `UID:${b.id}@wishwood`,
    `DTSTART;VALUE=DATE:${isoToIcalDate(b.checkin)}`,
    `DTEND;VALUE=DATE:${isoToIcalDate(b.checkout)}`,
    `SUMMARY:${b.guest} · ${b.channel}`,
    `STATUS:${b.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
  ].join('\r\n');
}
export function buildIcal(name, bookings) {
  const events = (Array.isArray(bookings) ? bookings : []).map(toIcalEvent);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wishwood Engine//EN', 'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:Wishwood · ${name || ''}`, ...events, 'END:VCALENDAR'].join('\r\n');
}
