// Which files of a job folder a saved project keeps, and which it does not keep yet: the one
// place that says so. When projects begin to keep another file, move its name from the second
// list to the first, here and in docs/saved-projects.md. A folder's name ends in a slash.
import { PRESENTER_FILE } from '../../media-executor/src/voice/presenter-file.ts';
import { TAKES_FILE } from '../../media-executor/src/voice/takes.ts';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { DRAFT_FILE, RENDER_COUNT_FILE } from './draft-record.ts';
import { PLAN_FINGERPRINT_FILE, REPLY_CACHE_FOLDER } from './plan-files.ts';
import { TRACE_SESSION_FILE } from './trace-session.ts';
import { VOICE_COST_FILE, VOICE_COST_HISTORY_FILE } from './voice-cost.ts';

// Of voice/ only the files that voice.json names and the paid clips are kept; what else lies there is
// named to the person one by one.
export const KEPT_NAMES = ['deck.json', 'plan.json', 'assets/', VOICE_FILE, 'voice/'];

export const UNSTORED_NAMES = [
  // The list of every take that was recorded in the script editor, and whose face is shown. The takes
  // themselves lie in voice/takes/.
  TAKES_FILE, PRESENTER_FILE,
  // What `render` writes.
  'video.mp4', 'manifest.json', 'captions.vtt', 'captions.srt', 'render-report.json',
  'plan-cost.json', 'plan-cost-history.jsonl', VOICE_COST_FILE, VOICE_COST_HISTORY_FILE,
  `${REPLY_CACHE_FOLDER}/`,
  // The second is what `collect` leaves when it was stopped before the end.
  'repository-evidence.json', 'repository-evidence.partial.json',
  // The files that `brief` and `update` replaced.
  'deck.previous.json', 'plan.previous.json',
  // What `story` reads and makes, and what `facts` finds.
  'source.json', 'story.json', 'brief.json', 'story-cost.json', 'story-cost-history.jsonl', 'facts-check.json',
  // In an opened project it is missing, so `plan` there wants --replace. That is the safe side.
  PLAN_FINGERPRINT_FILE,
  // Without these, `check` and `render` in an opened project add nothing to the plan's trace.
  TRACE_SESSION_FILE, DRAFT_FILE, RENDER_COUNT_FILE,
];
