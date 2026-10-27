// run-gate.mjs — proof-of-play for the Wishwood client build. Mutation-gates the
// domain + governance kernels, and fuzzes them (a hostile channel feed or proposal
// must never throw the engine).
import { runMutations, fuzz } from './witness.mjs';
import { parseIcal, canonicalReservation, mergeChannels } from '../kernel/reservations.mjs';
import { verdict, classifyBookingAction } from '../kernel/sididy.mjs';
import { stayOf, stayChecks, auditStay, guardOf, guardChecks, calendarOf, occupancyDigest } from '../node/wishwood-node.mjs';

const TEST = ['node', '--test', 'test/reservations.test.mjs', 'test/sididy.test.mjs', 'test/wishwood-node.test.mjs'];
const FILES = ['kernel/reservations.mjs', 'kernel/sididy.mjs', 'node/wishwood-node.mjs'];

let clean = true;
console.log('── mutation gate ─────────────────────────────────────────');
for (const f of FILES) {
  const r = runMutations(f, { testCmd: TEST });
  if (r.baselineFailed) { console.log(`  ${f}: BASELINE RED — ${r.reason}`); clean = false; continue; }
  const ig = r.ignored.length ? ` (+${r.ignored.length} baselined)` : '';
  console.log(`  ${f}: ${r.killed}/${r.total} killed  score=${r.score}${ig}  ${r.clean ? 'CLEAN' : 'THEATRE'}`);
  for (const s of r.survived) console.log(`     SURVIVED L${s.line}  ${s.mutation}  | ${s.snippet}`);
  clean = clean && r.clean;
}

console.log('\n── fuzz gate (a hostile feed/proposal must never throw) ──');
const targets = {
  'parseIcal(garbage)': (x) => parseIcal(x),
  'canonicalReservation(garbage)': (x) => canonicalReservation(x, x),
  'mergeChannels(garbage)': (x) => mergeChannels(x),
  'verdict(garbage)': (x) => verdict(x, x, 0),
  'classifyBookingAction(garbage)': (x) => classifyBookingAction(x),
  'stayOf(garbage)': (x) => stayOf(x, x),
  'stayChecks(garbage)': (x) => stayChecks(x),
  'auditStay(garbage)': (x) => auditStay(x, x),
  'guardOf(garbage)': (x) => guardOf(x),
  'guardChecks(garbage)': (x) => guardChecks(x),
  'calendarOf(garbage)': (x) => calendarOf(x),
  'occupancyDigest(garbage)': (x) => occupancyDigest(x),
};
for (const [name, fn] of Object.entries(targets)) {
  const r = await fuzz(fn);
  console.log(`  ${name}: ${r.neverThrows ? 'never throws — OK' : 'THREW on ' + r.throwsOn.map(t => t.input).join(', ')}`);
  clean = clean && r.neverThrows;
}

console.log(clean ? '\n=== ALL CLEAN ===' : '\n=== SURVIVORS / THROWS REMAIN ===');
process.exit(clean ? 0 : 1);
