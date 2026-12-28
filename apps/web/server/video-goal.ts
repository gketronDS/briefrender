// What the viewer should be able to do after the video, in the person's own words. It is kept with
// the video as video-goal.json. Nothing reads it yet: the free stand-in's words do not follow it.
import { join } from 'node:path';
import { z } from 'zod';
import { writeJsonFile } from '../../cli/src/plan-files.ts';
import { MAX_OUTCOME_LENGTH } from './new-video-types.ts';

export const VIDEO_GOAL_FILE = 'video-goal.json';

export const ViewerOutcomeSchema = z.string().trim().min(1).max(MAX_OUTCOME_LENGTH);

export const VideoGoalSchema = z.strictObject({
  schema_version: z.literal(1),
  viewer_outcome: ViewerOutcomeSchema,
});

export async function writeVideoGoal(folder: string, viewerOutcome: string): Promise<void> {
  const goal = VideoGoalSchema.parse({ schema_version: 1, viewer_outcome: viewerOutcome });
  await writeJsonFile(join(folder, VIDEO_GOAL_FILE), goal);
}
