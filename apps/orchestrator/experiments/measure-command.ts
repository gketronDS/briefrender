// Prints how often the fact check is right about the marked narrations. Free.
//   npm run measure-checks
import { checkerQuality, likelyShare, precisionWhen } from './checker-quality.ts';
import type { CheckerQuality } from './checker-quality.ts';
import { measureFactCheck } from './measure-fact-check.ts';
import type { MeasuredNarration } from './measure-fact-check.ts';
import { NARRATION_EXAMPLES_VERSION } from './narration-examples.ts';

const percent = (share: number | null) => (share === null ? 'no answer' : `${Math.round(share * 100)}%`);

function counted(count: number, total: number): string {
  const likely = likelyShare(count, total);
  const range = likely === null ? '' : `, probably ${percent(likely.lowest)} to ${percent(likely.highest)}`;
  return `${count} of ${total} (${percent(total === 0 ? null : count / total)}${range})`;
}

function printQuality(title: string, quality: CheckerQuality): void {
  console.log(`\n${title}`);
  console.log(`  wrong narrations caught (recall):         ${counted(quality.wrongFlagged, quality.wrong)}`);
  console.log(`  right narrations stopped (false alarms):  ${counted(quality.rightFlagged, quality.right)}`);
  console.log(`  alarms that were right (precision):       ${counted(quality.wrongFlagged, quality.wrongFlagged + quality.rightFlagged)}`);
  console.log(`  the same if 1 narration in 10 is wrong:   ${percent(precisionWhen(0.1, quality))}`);
  console.log(`  of which the check did not compare:       ${quality.notLooked} of ${quality.wrong + quality.right}`);
}

function printByKind(measured: readonly MeasuredNarration[]): void {
  for (const kind of new Set(measured.map((item) => item.kind))) {
    const ofKind = measured.filter((item) => item.kind === kind);
    const flagged = ofKind.filter((item) => item.answer === 'flagged').length;
    const mark = ofKind.every((item) => item.isWrong) ? 'wrong' : 'right';
    console.log(`    ${mark}, ${kind}: ${flagged} of ${ofKind.length} flagged`);
  }
}

console.log(`Marked narrations, version ${NARRATION_EXAMPLES_VERSION}. Marked by one AI and blindly by a second, which agreed; not yet by a person.`);
for (const inDeck of [false, true]) {
  for (const cites of [true, false]) {
    const measured = await measureFactCheck({ cites, inDeck });
    const place = inDeck ? 'One scene of eight; the other seven read out their slides' : 'The only scene of the plan';
    printQuality(`${place}. ${cites ? 'It cites its evidence, as the planner asks' : 'It cites nothing'}`, checkerQuality(measured));
    printByKind(measured);
  }
}
