// The comparison of two runs as text for a person: the verdict first, then what is behind it.
import type { Comparison, DimensionResult, Spending } from './compare-runs.ts';
import type { Blame, ClaimChange, Tally } from './failure-analysis.ts';

const VERDICTS: Record<Comparison['verdict'], string> = {
  better: 'The candidate is better.',
  worse: 'The candidate is worse.',
  about_the_same: 'The two versions are about the same.',
  not_enough_evidence: 'Not enough evidence to tell the versions apart. This does not mean that nothing got worse.',
  blocked: 'Blocked: a critical claim fails that never failed before.',
  incomplete: 'No verdict: some attempts were not run or are not decided yet.',
  not_asked: 'No verdict: no case asks about this.',
};

const plain = (name: string) => name.replaceAll('_', ' ');
const points = (share: number) => `${share > 0 ? '+' : ''}${(share * 100).toFixed(0)}`;
const usd = (amount: number | null) => (amount === null ? 'not known' : `$${amount.toFixed(4)}`);

export function reportLines(comparison: Comparison): string[] {
  const { isRehearsal, verdict, decides, blockedBy, dimensions, changes, crashes, capabilities, spending } = comparison;
  const worse = changes.filter((change) => change.change === 'worse');
  const better = changes.filter((change) => change.change === 'better');
  return [
    ...(isRehearsal ? ['REHEARSAL with stand-in replies. It shows that the machinery works and says nothing about quality.', ''] : []),
    VERDICTS[verdict],
    `The question decided before the run was about ${plain(decides)}.`,
    ...blockedBy.map((change) => `  ${change.caseId}, ${change.claimId}: failed ${timesOf(change.after)}`),
    '',
    'Per dimension, in points from 0 to 100',
    ...dimensions.map(dimensionLine),
    ...section('Claims that got worse', worse.map(changeLines)),
    ...section('Claims that got better', better.map(changeLines)),
    ...section('Attempts that crashed', crashes.map((crash) => [`  ${crash.caseId}: ${crash.before} before, ${crash.after} after (${crash.codes.join(', ')})`])),
    ...section('Failed claims per capability', capabilities.map((item) => [`  ${plain(item.capability)}: ${item.before} before, ${item.after} after`])),
    '',
    'Cost and time (kinds of cost are never added up)',
    ...spendingLines(spending.before, spending.after),
  ];
}

function section(title: string, blocks: string[][]): string[] {
  return blocks.length === 0 ? ['', `${title}: none`] : ['', title, ...blocks.flat()];
}

function dimensionLine({ dimension, finding, range, families, undecidedCases }: DimensionResult): string {
  const start = `  ${plain(dimension)}: ${plain(finding)}`;
  if (undecidedCases.length > 0) {
    return `${start}; waiting for ${undecidedCases.join(', ')}`;
  }
  if (range === null) {
    return start;
  }
  const likely = range.likely === null ? 'too few cases for a range' : `probably ${points(range.likely.lowest)} to ${points(range.likely.highest)}`;
  return `${start}, ${points(range.average)} on average, ${likely}, from ${families} unrelated ${families === 1 ? 'case' : 'cases'}`;
}

function changeLines(change: ClaimChange): string[] {
  const { caseId, claimId, dimension, critical, before, after, blamed, why } = change;
  return [
    `  ${caseId}, ${claimId}${critical ? ' (critical)' : ''}, affects ${plain(dimension)}`,
    `    failed ${timesOf(before)} before and ${timesOf(after)} after`,
    `    where: ${blamed.map(({ blame, attempts }) => `${blameText(blame)} (${attempts})`).join('; ')}`,
    ...(why === null ? [] : [`    why: ${why}`]),
  ];
}

function timesOf({ notMet, undecided, marked }: Tally): string {
  return `${notMet} of ${marked} times${undecided === 0 ? '' : `, ${undecided} not decided`}`;
}

function blameText({ step, isCertain }: Blame): string {
  if (step === null) {
    return 'unknown, no step was recorded';
  }
  return isCertain ? plain(step) : `${plain(step)} or earlier, because the step before it was not recorded`;
}

function spendingLines(before: Spending, after: Spending): string[] {
  const line = (what: string, read: (spending: Spending) => string) => `  ${what}: ${read(before)} before, ${read(after)} after`;
  return [
    line('model, estimated', (spending) => usd(spending.modelEstimatedUsd)),
    line('model, billed', (spending) => usd(spending.modelPaidUsd)),
    line('judges, estimated', (spending) => usd(spending.judgeEstimatedUsd)),
    line('voice and rendering, estimated', (spending) => usd(spending.voiceAndRenderEstimatedUsd)),
    line('seconds per attempt', (spending) => spending.secondsPerAttempt.toFixed(1)),
    line('retries', (spending) => String(spending.retries)),
  ];
}
