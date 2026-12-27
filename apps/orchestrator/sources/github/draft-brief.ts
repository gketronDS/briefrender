// A repository's record -> a first brief for a client update: what changed, what is not
// finished, and what the automatic checks said. A pure function with no model: every
// sentence comes from the record, and every point cites a fact that leads back to it. The words say
// "merged", never "released" or "live": a GitHub release in the record does not show what customers have.
//
// The same record always gives the same brief. A fact about the same thing keeps its id from
// one record to the next, and the slides keep their order, so two drafts can be compared.
// docs/client-update.md explains the choices.
import type { Brief, BriefPoint, BriefSlide, Fact } from '../../../../packages/contracts/src/brief.ts';
import { FactSourceSchema } from '../../../../packages/contracts/src/brief.ts';
import { DeliveryAssessmentSchema } from '../../../../packages/contracts/src/delivery-assessment.ts';
import { clipped } from '../../../../packages/contracts/src/printable-text.ts';
import type { PullRequestEvidence, RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { fitsAsHeading, fitsAsTitle } from '../../../../packages/render/src/slide/layout.ts';
import { assessDelivery } from './assess-delivery.ts';
import type { DeliveryAssessment } from './assess-delivery.ts';
import { describeWindow, fullDay } from './describe-record.ts';
import { plainTitle, titlePoint } from './draft-title.ts';

const POINTS_PER_SLIDE = 3;
// Enough for a video of a minute or two. The closing slide says how many there are in all.
const MAX_MERGED_SHOWN = 9;
const MAX_OTHERS_SHOWN = 3;

interface AssessedPullRequest {
  pullRequest: PullRequestEvidence;
  assessment: DeliveryAssessment;
  // assessDelivery's sentence. It can hold a branch name as GitHub gave it.
  sentence: string;
}

// The pull requests in some states, and the fact that counts them.
interface Group {
  members: AssessedPullRequest[];
  // The ones that get a point of their own.
  shown: AssessedPullRequest[];
  countFact: Fact;
}

// What makes a group: the states its members are in, and the sentence of its fact.
interface GroupPlan {
  id: string;
  states: DeliveryAssessment[];
  maxShown: number;
  statement: (changes: string) => string;
}

type GroupName = 'merged' | 'reverted' | 'elsewhere' | 'open' | 'dropped';

// Which group each state belongs to. 'merged' is what reached the default branch and was
// not found to be reverted there, whatever the checks said. The type asks for every state, so a new one cannot be left out of the brief.
const GROUP_OF_STATE: Record<DeliveryAssessment, GroupName> = {
  delivered_and_checked: 'merged',
  delivered_checked_before_merge: 'merged',
  delivered_checks_failing: 'merged',
  delivered_checks_pending: 'merged',
  delivered_checks_unavailable: 'merged',
  delivered_unchecked: 'merged',
  delivered_then_reverted: 'reverted',
  merged_elsewhere: 'elsewhere',
  merged_reach_unknown: 'elsewhere',
  in_progress: 'open',
  dropped: 'dropped',
};

function statesOf(group: GroupName): DeliveryAssessment[] {
  return DeliveryAssessmentSchema.options.filter((state) => GROUP_OF_STATE[state] === group);
}

// Null when the record lists no pull request, because then there is nothing to say.
export function draftBrief(evidence: RepositoryEvidence): Brief | null {
  if (evidence.pull_requests.length === 0) {
    return null;
  }
  const context = { defaultBranch: evidence.repository.default_branch, collectedAt: evidence.collected_at };
  const assessed = evidence.pull_requests.map((pullRequest) => ({ pullRequest, ...assessDelivery(pullRequest, context) }));
  const makeGroup = ({ id, states, maxShown, statement }: GroupPlan): Group => {
    const members = assessed.filter(({ assessment }) => states.includes(assessment)).sort(comparePlaces);
    return { members, shown: members.slice(0, maxShown), countFact: countFact(id, states, statement, members, evidence) };
  };

  const branch = branchInWords(evidence.repository.default_branch);
  const reverted = makeGroup({
    id: 'f_count_reverted',
    states: statesOf('reverted'),
    maxShown: MAX_OTHERS_SHOWN,
    statement: (changes) => `${changes} merged into ${branch}, then reverted.`,
  });
  const merged = makeGroup({
    id: 'f_count_merged',
    states: statesOf('merged'),
    maxShown: MAX_MERGED_SHOWN,
    statement: (changes) => `${changes} merged into ${branch}${reverted.members.length > 0 ? ', not counting the reverted ones' : ''}.`,
  });
  const elsewhere = makeGroup({
    id: 'f_count_elsewhere',
    states: statesOf('elsewhere'),
    maxShown: MAX_OTHERS_SHOWN,
    statement: (changes) => `${changes} merged into another branch, and not known to be in ${branch}.`,
  });
  const open = makeGroup({
    id: 'f_count_open',
    states: statesOf('open'),
    maxShown: MAX_OTHERS_SHOWN,
    statement: (changes) => `${changes} still open when the record was made.`,
  });
  const dropped = makeGroup({
    id: 'f_count_dropped',
    states: statesOf('dropped'),
    maxShown: 0,
    statement: (changes) => `${changes} closed without being merged.`,
  });
  const checks = CHECK_RESULTS.map((result) => ({
    ...result,
    ...makeGroup({ id: result.factId, states: [result.state], maxShown: 0, statement: (changes) => `${changes} merged into ${branch}: ${result.meaning}.` }),
  }));
  const foundChecks = checks.filter(({ members }) => members.length > 0);

  const groups = [merged, reverted, open, elsewhere, dropped];
  const subtitle = describeSelection(evidence);
  return {
    schema_version: 1,
    title: clipped(`${evidence.repository.name}: ${subtitle}`, 119),
    subtitle,
    facts: [
      ...groups.filter((each) => each === merged || each.members.length > 0).map(({ countFact }) => countFact),
      ...foundChecks.map(({ countFact }) => countFact),
      ...groups.flatMap(({ shown }) => shown.map(pullRequestFact)),
    ],
    slides: [
      titleSlide(evidence.repository.name),
      ...pointSlides('Merged', 'What changed', merged.shown.map(pullRequestPoint)),
      ...pointSlides('Reverted', revertedHeading(reverted), reverted.shown.map(pullRequestPoint)),
      ...pointSlides('In progress', 'Not merged yet', open.shown.map(pullRequestPoint)),
      ...pointSlides('Merged elsewhere', elsewhereHeading(branch), elsewhere.shown.map(pullRequestPoint)),
      ...pointSlides('Checks', 'What the automatic checks said', foundChecks.map(checksPoint)),
      { kind: 'closing', heading: 'What this update covers', points: closingPoints(branch, merged, reverted, open, elsewhere, dropped) },
    ],
  };
}

// The closing line has no room to say that some are left out, so the heading does.
function revertedHeading({ members, shown }: Group): string {
  return shown.length === members.length ? 'Merged, then taken back' : `Merged, then taken back (${shown.length} of ${members.length})`;
}

function elsewhereHeading(branch: string): string {
  return `Not known to be in ${branch}`;
}

const MAX_BRANCH_LENGTH = 30;

// The branch's own name, because a project's default branch need not be called main. The record
// allows only plain letters, digits and '._/-' in it, so a slide can draw every one.
function branchInWords(name: string): string {
  return name.length <= MAX_BRANCH_LENGTH && fitsAsHeading(elsewhereHeading(name)) ? name : 'the default branch';
}

// --- which pull requests come first ---------------------------------------------------------

// People's changes come before those of a bot, such as a weekly update of many dependencies,
// and then the newest first.
function comparePlaces(first: AssessedPullRequest, second: AssessedPullRequest): number {
  const byAuthor = Number(isFromBot(first.pullRequest)) - Number(isFromBot(second.pullRequest));
  const byTime = decidingTime(second.pullRequest) - decidingTime(first.pullRequest);
  return byAuthor || byTime || second.pullRequest.number - first.pullRequest.number;
}

// GitHub ends the login of an app's account so, and allows no brackets in a person's.
function isFromBot({ author_login }: PullRequestEvidence): boolean {
  return author_login?.endsWith('[bot]') ?? false;
}

function decidingTime({ merged_at, updated_at }: PullRequestEvidence): number {
  return Date.parse(merged_at ?? updated_at);
}

// --- facts ----------------------------------------------------------------------------------

function changes(count: number): string {
  return count === 1 ? '1 change' : `${count} changes`;
}

function countFact(
  id: string,
  states: DeliveryAssessment[],
  statement: (changes: string) => string,
  members: AssessedPullRequest[],
  evidence: RepositoryEvidence,
): Fact {
  const { repository, collected_at } = evidence;
  const pull_requests = members.map(({ pullRequest }) => pullRequest.number).sort((first, second) => first - second);
  return {
    id,
    statement: statement(changes(members.length)),
    value: members.length,
    source: { kind: 'delivery_count', repository: `${repository.owner}/${repository.name}`, collected_at, states, pull_requests },
  };
}

const FACT_STATES = { merged: 'merged', open: 'open', closed_unmerged: 'closed' } as const;
const MAX_STATEMENT_LENGTH = 300;
// A brief holds the first 40 digits of a commit id; GitHub's longer ids start the same way.
const MAX_COMMIT_DIGITS = 40;

function factIdOf({ pullRequest }: AssessedPullRequest): string {
  return `f_pr_${pullRequest.number}`;
}

function pullRequestFact(assessed: AssessedPullRequest): Fact {
  const { number, title, state, head_commit } = assessed.pullRequest;
  const statement = `Pull request ${number}, "${clipped(plainTitle(title), 100)}": ${withoutUnseen(assessed.sentence)}`;
  const source = { kind: 'pull_request', number, state: FACT_STATES[state], head_sha: head_commit.slice(0, MAX_COMMIT_DIGITS) } as const;
  // The exact title, so that `facts` can compare it, or none when a brief cannot hold it.
  const withTitle = FactSourceSchema.safeParse({ ...source, title });
  return { id: factIdOf(assessed), statement: clipped(statement, MAX_STATEMENT_LENGTH - 1), source: withTitle.success ? withTitle.data : source };
}

// A brief refuses control characters and the marks that reorder text; a branch name may hold some.
function withoutUnseen(text: string): string {
  return text.replace(/[\p{C}\u2028\u2029]/gu, '');
}

// --- slides ---------------------------------------------------------------------------------

function titleSlide(repositoryName: string): BriefSlide {
  const heading = `What changed in ${repositoryName}`;
  const isUsable = heading.length <= 70 && fitsAsTitle(heading);
  return { kind: 'title', kicker: 'Client update', heading: isUsable ? heading : 'What changed' };
}

// Which pull requests the record covers, for the title slide: 'Changes from 21 to 24 December 2026'.
function describeSelection({ selection, collected_at, pull_requests }: RepositoryEvidence): string {
  const day = fullDay(collected_at);
  const count = pull_requests.length;
  switch (selection.kind) {
    case 'window':
      return `Changes ${describeWindow(selection)}`;
    case 'newest':
      return `The ${count === 1 ? 'most recent change' : `${count} most recently updated changes`}, as of ${day}`;
    case 'numbers':
      return `${count === 1 ? '1 selected change' : `${count} selected changes`}, as of ${day}`;
  }
}

// As many slides as the points need, numbered when there are several.
function pointSlides(kicker: string, heading: string, points: BriefPoint[]): BriefSlide[] {
  const slideCount = Math.ceil(points.length / POINTS_PER_SLIDE);
  return Array.from({ length: slideCount }, (_, index) => ({
    kind: 'points' as const,
    kicker,
    heading: slideCount === 1 ? heading : `${heading} (${index + 1} of ${slideCount})`,
    points: points.slice(index * POINTS_PER_SLIDE, (index + 1) * POINTS_PER_SLIDE),
  }));
}

function pullRequestPoint(assessed: AssessedPullRequest): BriefPoint {
  const { title, number } = assessed.pullRequest;
  return { text: titlePoint(title, number), fact_ids: [factIdOf(assessed)] };
}

interface CheckResult {
  state: DeliveryAssessment;
  factId: string;
  // Follows '3 changes merged into main: '.
  meaning: string;
  point: (count: number) => string;
  // Whether the point names the changes: a client will ask which ones have a problem.
  namesThem: boolean;
}

// In the order they are shown.
const CHECK_RESULTS: CheckResult[] = [
  {
    state: 'delivered_and_checked',
    factId: 'f_checks_passed',
    meaning: 'the checks passed at the merged commit',
    point: (count) => `${changes(count)} passed the checks on the merged code`,
    namesThem: false,
  },
  {
    state: 'delivered_checked_before_merge',
    factId: 'f_checks_before_merge',
    meaning: 'the checks passed before the merge, and none settled the merged result',
    point: (count) => `${changes(count)} passed the checks before merging only`,
    namesThem: false,
  },
  {
    state: 'delivered_checks_failing',
    factId: 'f_checks_failing',
    meaning: 'at least one check did not pass',
    point: (count) => `${changes(count)} with a check that did not pass`,
    namesThem: true,
  },
  {
    state: 'delivered_checks_pending',
    factId: 'f_checks_pending',
    meaning: 'no check failed, but at least one has no final result',
    point: (count) => `${changes(count)} with a check that has no final result`,
    namesThem: true,
  },
  {
    state: 'delivered_checks_unavailable',
    factId: 'f_checks_unavailable',
    meaning: 'what the checks said is not known',
    point: (count) => `${changes(count)} with checks that are not known`,
    namesThem: true,
  },
  {
    state: 'delivered_unchecked',
    factId: 'f_checks_none',
    meaning: 'no check gave a verdict',
    point: (count) => `${changes(count)} that no check gave a verdict on`,
    namesThem: true,
  },
];

const MAX_NAMED = 2;

function checksPoint({ members, countFact: fact, point, namesThem }: CheckResult & Group): BriefPoint {
  const text = point(members.length);
  if (!namesThem) {
    return { text, fact_ids: [fact.id] };
  }
  const named = members.slice(0, MAX_NAMED).map(({ pullRequest }) => `#${pullRequest.number}`).join(', ');
  const restCount = members.length - MAX_NAMED;
  return { text: `${text} (${named}${restCount > 0 ? ` and ${restCount} more` : ''})`, fact_ids: [fact.id] };
}

function closingPoints(branch: string, merged: Group, reverted: Group, open: Group, elsewhere: Group, dropped: Group): BriefPoint[] {
  const mergedPoint: BriefPoint = { text: `${changes(merged.members.length)} merged into ${branch}${shownNote(merged)}`, fact_ids: [merged.countFact.id] };
  if (reverted.members.length > 0) {
    const count = reverted.members.length;
    mergedPoint.text = merged.members.length === 0 ? `${changes(count)} merged into ${branch}, then reverted` : `${mergedPoint.text}, ${count} more reverted`;
    mergedPoint.fact_ids.push(reverted.countFact.id);
  }
  const points = [mergedPoint];
  if (open.members.length > 0) {
    points.push({ text: `${changes(open.members.length)} still in progress${shownNote(open)}`, fact_ids: [open.countFact.id] });
  }
  // Both on one line, because a slide has room for three points.
  const others: string[] = [];
  const otherFactIds: string[] = [];
  if (elsewhere.members.length > 0) {
    others.push(`${changes(elsewhere.members.length)} merged elsewhere${shownNote(elsewhere)}`);
    otherFactIds.push(elsewhere.countFact.id);
  }
  if (dropped.members.length > 0) {
    others.push(`${changes(dropped.members.length)} closed without merging`);
    otherFactIds.push(dropped.countFact.id);
  }
  return others.length === 0 ? points : [...points, { text: others.join(', '), fact_ids: otherFactIds }];
}

// Said whenever the slides leave some out, so a part is not taken for the whole.
function shownNote({ members, shown }: Group): string {
  return shown.length === members.length ? '' : ` (${shown.length} shown here)`;
}
