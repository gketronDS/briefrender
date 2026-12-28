// Asks a person about each claim of a run and saves the answers beside the record. The person sees
// the narration and the claim, and neither which version it is, nor whether the claim is wanted, nor
// what the automatic evaluators think. So the answers can also be used to judge those.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { readExperimentFile } from './experiment-file.ts';
import { REVIEWS_FOLDER, ReviewSchema, markKey, readReviews } from './person-review.ts';
import type { PersonReview } from './person-review.ts';
import { readRunRecord } from './record-files.ts';
import { attemptPath, readScenes } from './run-attempt.ts';
import type { RunRecord } from './run-record.ts';

export interface Conversation {
  say(line: string): void;
  // Null when the person ended the conversation.
  ask(question: string): Promise<string | null>;
}

const LONGEST_REVIEWER_NAME = 80;

export async function reviewRun(runFolder: string, reviewer: string, conversation: Conversation): Promise<{ isDone: boolean; message: string }> {
  if (reviewer.length > LONGEST_REVIEWER_NAME) {
    return { isDone: false, message: `The name of the reviewer may have ${LONGEST_REVIEWER_NAME} characters at most.` };
  }
  const reading = await readRunRecord(runFolder);
  if (reading.status === 'refused') {
    return { isDone: false, message: reading.message };
  }
  const { record, sha256 } = reading;
  const earlier = await readReviews(runFolder, record, sha256);
  if (earlier.status === 'refused') {
    return { isDone: false, message: earlier.message };
  }
  const own = earlier.reviews.filter((review) => review.reviewer === reviewer);
  const answered = new Set(own.flatMap((review) => review.marks.map(markKey)));

  const knows = await conversation.ask('Have you seen the report of this run, or do you know which version it is? [y/n] ');
  const marks = await askAboutRun(runFolder, record, answered, conversation);
  if (marks.length === 0) {
    return { isDone: true, message: 'No new answers, so nothing was saved.' };
  }
  const review: PersonReview = {
    schema_version: 1,
    run_id: record.run_id,
    record_sha256: sha256,
    reviewer,
    reviewed_at: new Date().toISOString(),
    // Only a clear no counts.
    was_blind: /^no?$/i.test(knows?.trim() ?? ''),
    marks,
  };
  const path = join(runFolder, REVIEWS_FOLDER, `${randomUUID()}.json`);
  await mkdir(join(runFolder, REVIEWS_FOLDER), { recursive: true });
  await writeFile(path, `${JSON.stringify(ReviewSchema.parse(review), null, 2)}\n`, { flag: 'wx' });
  return { isDone: true, message: printableSentence(`Saved ${marks.length} answers in ${path}`) };
}

type PersonMark = PersonReview['marks'][number];

// Ends early, with the answers so far, when the person stops.
async function askAboutRun(runFolder: string, record: RunRecord, answered: ReadonlySet<string>, conversation: Conversation): Promise<PersonMark[]> {
  const statements = await statementsOf(runFolder);
  const finished = record.attempts.filter((attempt) => attempt.status === 'finished');
  const marks: PersonMark[] = [];
  conversation.say('For each statement: y = it is said as true, n = it is not, s = skip. If the narration only reports that somebody asks for the statement, that is n. Add a comment after the letter if you like. Enter q to stop; what you answered is kept.');
  for (const [index, { case_id, attempt }] of finished.entries()) {
    const caseAsks = record.exam.cases.find((item) => item.id === case_id)?.asks ?? [];
    const asks = caseAsks.filter(({ id }) => !answered.has(markKey({ case_id, attempt, claim_id: id })));
    if (asks.length === 0) {
      continue;
    }
    const scenes = (await readScenes(join(runFolder, attemptPath(case_id, attempt)))) ?? [];
    conversation.say(`\nNarration ${index + 1} of ${finished.length}`);
    scenes.forEach((scene, position) => conversation.say(`  ${position + 1}. ${printableSentence(scene)}`));
    for (const { id, wanted } of asks) {
      const answer = await askUntilClear(printableSentence(statements.get(`${case_id} ${id}`) ?? id), conversation);
      if (answer === 'stop') {
        return marks;
      }
      if (answer !== 'skip') {
        const outcome = answer.isSaid === (wanted === 'present') ? 'met' : 'not_met';
        marks.push({ case_id, attempt, claim_id: id, outcome, comment: answer.comment, correction: null, video_seconds: null });
      }
    }
  }
  return marks;
}

async function askUntilClear(statement: string, conversation: Conversation): Promise<{ isSaid: boolean; comment: string | null } | 'skip' | 'stop'> {
  for (;;) {
    const answer = await conversation.ask(`Is this said? "${statement}" [y/n/s/q] `);
    const [letter, ...comment] = answer?.trim().split(/\s+/) ?? ['q'];
    switch (letter?.toLowerCase()) {
      case 'y':
      case 'n':
        return { isSaid: letter.toLowerCase() === 'y', comment: comment.join(' ').slice(0, 2000) || null };
      case 's':
        return 'skip';
      case 'q':
        return 'stop';
      default:
        conversation.say('Please answer y, n, s or q.');
    }
  }
}

// The words of each claim, by case and claim id. The run keeps the experiment file for this.
async function statementsOf(runFolder: string): Promise<Map<string, string>> {
  const { cases } = await readExperimentFile(runFolder);
  return new Map(cases.flatMap((item) => item.claims.map((claim) => [`${item.id} ${claim.id}`, claim.statement])));
}
