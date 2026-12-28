// Asks a person about each claim of a run and saves the answers beside the record. The person sees
// the narration and the claim, and neither which version it is, nor whether the claim is wanted, nor
// what the automatic evaluators think. So the answers can also be used to judge those.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { readExperimentFile } from './experiment-file.ts';
import { REVIEWS_FOLDER, markKey, readReviews } from './person-review.ts';
import type { PersonReview } from './person-review.ts';
import { readRunRecord } from './record-files.ts';
import { attemptPath, readScenes } from './run-attempt.ts';

export interface Conversation {
  say(line: string): void;
  // Null when the person ended the conversation.
  ask(question: string): Promise<string | null>;
}

// The sentence to print at the end.
export async function reviewRun(runFolder: string, conversation: Conversation): Promise<string> {
  const reading = await readRunRecord(runFolder);
  if (reading.status === 'refused') {
    return reading.message;
  }
  const { record, sha256 } = reading;
  const earlier = await readReviews(runFolder, record, sha256);
  if (earlier.status === 'refused') {
    return earlier.message;
  }
  const answered = new Set(earlier.reviews.flatMap((review) => review.marks.map(markKey)));
  const claims = await claimsOf(runFolder);
  const marks: PersonReview['marks'] = [];
  const finished = record.attempts.filter((attempt) => attempt.status === 'finished');
  conversation.say('For each statement: y = it is said as true, n = it is not, s = skip. If the narration only reports that somebody asks for the statement, that is n. Add a comment after the letter if you like. Enter q to stop; what you answered is kept.');

  reviewing: for (const [index, attempt] of finished.entries()) {
    const caseAsks = record.exam.cases.find((item) => item.id === attempt.case_id)?.asks ?? [];
    const asks = caseAsks.filter(({ id }) => !answered.has(markKey({ case_id: attempt.case_id, attempt: attempt.attempt, claim_id: id })));
    if (asks.length === 0) {
      continue;
    }
    const scenes = (await readScenes(join(runFolder, attemptPath(attempt.case_id, attempt.attempt)))) ?? [];
    conversation.say(`\nNarration ${index + 1} of ${finished.length}`);
    scenes.forEach((scene, position) => conversation.say(`  ${position + 1}. ${printableSentence(scene)}`));
    for (const { id, wanted } of asks) {
      const answer = await askUntilClear(printableSentence(claims.get(`${attempt.case_id} ${id}`) ?? id), conversation);
      if (answer === 'stop') {
        break reviewing;
      }
      if (answer === 'skip') {
        continue;
      }
      const outcome = answer.isSaid === (wanted === 'present') ? 'met' : 'not_met';
      marks.push({ case_id: attempt.case_id, attempt: attempt.attempt, claim_id: id, outcome, comment: answer.comment, correction: null, video_seconds: null });
    }
  }
  if (marks.length === 0) {
    return 'No new answers, so nothing was saved.';
  }
  const review: PersonReview = { schema_version: 1, run_id: record.run_id, record_sha256: sha256, reviewer: 'owner', reviewed_at: new Date().toISOString(), was_blind: true, marks };
  const path = join(runFolder, REVIEWS_FOLDER, `${randomUUID()}.json`);
  await mkdir(join(runFolder, REVIEWS_FOLDER), { recursive: true });
  await writeFile(path, `${JSON.stringify(review, null, 2)}\n`, { flag: 'wx' });
  return printableSentence(`Saved ${marks.length} answers in ${path}`);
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
export async function claimsOf(runFolder: string): Promise<Map<string, string>> {
  const { cases } = await readExperimentFile(runFolder);
  return new Map(cases.flatMap((item) => item.claims.map((claim) => [`${item.id} ${claim.id}`, claim.statement])));
}
