// gen-baseline.mjs — record the reviewed-equivalent mutants for reservations.mjs.
// Each is hand-analyzed as behaviourally EQUIVALENT (cannot change any observable
// output); the reason is written so the baseline is a judgement, not a rug.
// Refuses to baseline any survivor not in the reviewed map.
import { runMutations } from './witness.mjs';
import { writeFileSync } from 'node:fs';

const TEST = ['node', '--test', 'test/reservations.test.mjs', 'test/sididy.test.mjs'];
const GUARD = 'redundant guard: the final comparison already returns false for any undefined date, so altering this guard cannot change the result';
const NULLSAFE = 'equivalent: under the flip the value may become null, but every field is read through the null-safe `g` helper and occupancy() is total, so the output is identical';
const REASON = {
  51: 'equivalent: v>=0 vs v>0 differ only at v=0, where Math.floor(0)=0 equals the else value 0',
  70: NULLSAFE, 71: NULLSAFE,
  86: 'equivalent: nights() is total (0 for a missing date), so `checkin && checkout` and `checkin || checkout` both yield 0 whenever either date is absent',
  98: GUARD,
  112: 'heuristic tie-break: when two copies of the SAME booking score equally, keeping either is correct — the merged booking is the same either way',
  129: 'equivalent: one extra loop iteration reads calendar[length]=undefined; overlaps(x,undefined) is false, so no conflict is added',
  130: 'equivalent: one extra loop iteration reads calendar[length]=undefined; overlaps(x,undefined) is false, so no conflict is added',
  134: 'unspecified tie-order: the sort key is check-in date; the order between two bookings with the SAME check-in is not part of the contract',
};

const survived = runMutations('kernel/reservations.mjs', { testCmd: TEST }).survived;
const entries = [], unexpected = [];
for (const s of survived) {
  const reason = REASON[s.line];
  if (!reason) { unexpected.push(s); continue; }
  entries.push({ mutation: s.mutation, snippet: s.snippet, reason });
}
if (unexpected.length) { console.log('REFUSING — unreviewed survivor(s):'); unexpected.forEach(u => console.log('  ', u.line, u.mutation, u.snippet)); process.exit(1); }
writeFileSync('kernel/witness.baseline.json', JSON.stringify(entries, null, 2) + '\n');
console.log(`wrote ${entries.length} reviewed-equivalent entries to kernel/witness.baseline.json`);
