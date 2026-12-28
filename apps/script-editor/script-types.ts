// What the server and the page say to each other, as JSON. Types only: the page's files import
// them with `import type`, which leaves nothing behind in the browser.
import type { RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import type { PresenterCorner, PresenterSize } from '../../packages/render/src/presenter-layout.ts';

// A slide drawn from a brief, in pixels of a 1920 x 1080 frame: the numbers FFmpeg is given.
export interface DrawnSlideView {
  width: number;
  height: number;
  backgroundColor: string;
  boxes: { x: number; y: number; width: number; height: number; color: string }[];
  texts: { text: string; fontUrl: string; fontSizePx: number; color: string; align: 'left' | 'center'; x: number; baselineY: number }[];
  // Laid over the texts, then the logo over them.
  pictures: PictureOnSlide[];
  logo: PictureOnSlide | null;
}

export interface PictureOnSlide {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SlideView =
  | { kind: 'picture'; url: string }
  | { kind: 'drawing'; drawing: DrawnSlideView }
  // Why nothing can be shown.
  | { kind: 'none'; reason: string };

// One line about where a fact comes from. `href` is set only for an http or https address.
export interface SourceLine {
  label: string;
  text: string;
  href: string | null;
}

export interface FactView {
  statement: string;
  value: string | null;
  sourceLines: SourceLine[];
}

// One element of the slide that the narration cites.
export interface SourceView {
  // 'point', 'chart', 'table', ...
  kind: string;
  // The cited pieces of evidence, as the deck words them.
  evidence: string[];
  // Only a deck made from a brief has facts.
  facts: FactView[];
}

export interface SourcesView {
  cited: SourceView[];
  // Citations that lead to nothing, one sentence each.
  problems: string[];
}

export interface AudioView {
  // 'no_words': nothing to speak. 'unusable': there is an entry, but not for a changed narration.
  // 'matches', 'silent' and 'recorded': the audio was made for these words, by a voice, as
  // silence, or as a recording that this program cannot listen to.
  state: 'no_words' | 'none' | 'matches' | 'silent' | 'recorded' | 'outdated' | 'unusable';
  message: string;
  // Present whenever the file can be played, also when it is out of date.
  clip: { url: string; seconds: number; madeBy: string } | null;
}

// One recording of a scene. Every take is kept; at most one is the scene's audio.
export interface TakeView {
  // 1, 2, 3 ... within the scene; never used again for another recording.
  number: number;
  url: string;
  seconds: number;
  // Whether the scene's recording in the voice folder is this take and voice.json names it.
  inUse: boolean;
  // False when the scene's saved words have changed since the take was recorded.
  forTheseWords: boolean;
  // 'recorded' on the page, or 'added': a file the person had put in the voice folder.
  origin: 'recorded' | 'added';
  // The picture of a camera recording, without sound. Null for a take of sound alone.
  video: { url: string; width: number; height: number } | null;
}

// Where the speaker's face goes in the whole video, and how large it is.
export interface PresenterView {
  corner: PresenterCorner;
  size: PresenterSize;
  // Why `render` refuses presenter.json. A camera file whose content was changed is found only by
  // `render` itself.
  problem: string | null;
}

export interface SceneCheckView {
  // 'not_compared' must never look like a good result.
  result: 'not_checked' | 'not_compared' | 'problem' | 'nothing_found';
  headline: string;
  lines: string[];
}

export interface SceneView {
  id: string;
  // The id as it is shown: any text may stand in a file.
  shownId: string;
  // The slide's title on one line. Null when the slide has no text.
  title: string | null;
  slide: SlideView;
  slideText: string;
  narration: string;
  // Names these words. It goes back with a recording, to say which words were read.
  wordsSha256: string;
  // False for an id with a '/', which no edit can name.
  canEdit: boolean;
  // How long the scene lasts in the video, and what decides that. Null when it has no usable length.
  length: { seconds: number; from: 'plan' | 'audio' } | null;
  // The same as the plan alone has it, without any audio.
  plannedSeconds: number | null;
  sources: SourcesView;
  audio: AudioView;
  // Whether voice.json names a recording of the person's own for this scene, usable or not, or a
  // voice run would take one that lies in the folder.
  usesRecording: boolean;
  // Newest first.
  takes: TakeView[];
  // False for a scene without words, or with an id that cannot be a file name.
  canRecord: boolean;
  // Whether the video shows the speaker's face here. 'other_audio': a face was chosen, but the scene's
  // audio is not the sound that was recorded with it, so the face is left out.
  face: 'none' | 'shown' | 'other_audio';
  check: SceneCheckView;
}

export interface VoiceSetupView {
  // Whether the key is there. The key itself never leaves the server.
  hasKey: boolean;
  // Of the paid audio there is, so that new scenes sound like the others.
  voice: string;
  model: string;
  models: { id: string; usdPer1000Characters: number }[];
  freeDrivers: ('say' | 'silence')[];
}

export interface ScriptView {
  folderName: string;
  // Names the folder itself, also after a restart of the editor; see job-id.ts.
  jobId: string;
  // Which plan this is; a save sends both back.
  revision: number;
  fingerprint: string;
  totalSeconds: number;
  wordsPerSecond: number;
  scenes: SceneView[];
  // The closing lines of the check command. Null when the plan holds no check result.
  checkLines: string[] | null;
  // Set when voice.json as a whole cannot be used.
  voiceFileProblem: string | null;
  // Set when takes.json cannot be used.
  takesProblem: string | null;
  presenter: PresenterView;
  voice: VoiceSetupView;
}

// Where the page finds a file that the manifest names.
export interface FileAddress {
  file: string;
  url: string;
}

export interface PlayerVideo {
  // What `render` would write as manifest.json now, and the digest of that file. With
  // `voiceProblems`, `render` would write nothing.
  manifest: RenderManifest;
  digest: string;
  pictures: FileAddress[];
  clips: FileAddress[];
  // The camera files of the scenes that show their speaker.
  presenters: FileAddress[];
  fonts: FileAddress[];
  captionNotes: string[];
  // One sentence for each scene that has a camera file but is shown without the face, as in the video,
  // and one for each face of a scene that the plan no longer has.
  facelessNotes: string[];
  // Why `render` refuses the audio there is; empty when it does not. A scene without audio that
  // fits is silent and has its planned length, and the others keep their sound.
  voiceProblems: string[];
}

// The finished video in the folder.
export interface VideoFileView {
  url: string;
  // Null when the video has no captions.
  captionsUrl: string | null;
  height: number;
  seconds: number;
  bytes: number;
  // In the picture, for everyone who watches.
  hasCaptions: boolean;
  hasSound: boolean;
  // False when the words, the slides or the audio changed since it was made.
  isCurrent: boolean;
}

// What would be made now.
export type NextVideo =
  | { state: 'ready'; hasSound: boolean }
  // Some of the audio is missing or does not fit; `problems` says which.
  | { state: 'only_without_sound'; problems: string[] }
  | { state: 'refused'; problems: string[] };

export interface DownloadView {
  // Of the plan that this answer is about, which may no longer be the one on the page. Null when
  // plan.json cannot be read; `next` then says why.
  fingerprint: string | null;
  file: VideoFileView | null;
  next: NextVideo;
}

// ── Requests ─────────────────────────────────────────────────────────────────

export interface SaveRequest {
  base_revision: number;
  base_fingerprint: string;
  scenes: { id: string; text: string }[];
}

export interface CheckRequest {
  base_fingerprint: string;
}

export interface VoicePreviewRequest {
  base_fingerprint: string;
  voice: string;
  model: string;
}

export interface VoiceSendRequest extends VoicePreviewRequest {
  // From the preview the person has just read.
  digest: string;
}

export interface FreeVoiceRequest {
  base_fingerprint: string;
  driver: 'say' | 'silence';
}

export interface PrepareVideoRequest {
  base_fingerprint: string;
  // The person was told that the video will have no sound, although there is some audio.
  without_sound: boolean;
}

// A recording itself is sent as it is, to /api/take, with the scene, the plan and
// the words that were read in headers.
export interface TakeChoiceRequest {
  base_fingerprint: string;
  scene_id: string;
  take: number;
  // Whether the take may be used although the scene's words have changed since.
  accept_other_words: boolean;
  // Whether a camera take shows its face too. True when left out.
  show_face?: boolean | undefined;
}

export interface PresenterRequest {
  base_fingerprint: string;
  corner: PresenterCorner;
  size: PresenterSize;
}

export interface TakeClearRequest {
  base_fingerprint: string;
  scene_id: string;
}

// ── Replies ──────────────────────────────────────────────────────────────────

// 'conflict': plan.json is not the plan the page was loaded with. 'busy': other work is running.
// 'no_answer' is never sent: the page says it itself when no answer came or none that it can read.
export interface Refusal {
  ok: false;
  reason: 'conflict' | 'busy' | 'refused' | 'no_answer';
  messages: string[];
}

export type ViewReply = { ok: true; view: ScriptView; notes: string[] } | Refusal;

export type TakeSavedReply = { ok: true; take: number; view: ScriptView; notes: string[] } | Refusal;
export type PlayerReply = { ok: true; video: PlayerVideo } | Refusal;

export type VoicePreviewReply =
  | { ok: true; kind: 'preview'; lines: string[]; sceneCount: number; maxCost: string; digest: string }
  // Every scene had its audio already, so voice.json was written and nothing is left to send.
  | { ok: true; kind: 'complete'; lines: string[] }
  | Refusal;

export type StartReply = { ok: true } | Refusal;

// The latest voice run of this server. A run can last minutes, so the page asks again and again.
export type VoiceRunView = { state: 'none' } | { state: 'running' } | { state: 'finished'; succeeded: boolean; lines: string[] };

export type DownloadReply = { ok: true; download: DownloadView } | Refusal;

// The latest video that this server was asked to make.
export type VideoRunView =
  | { state: 'none' }
  | { state: 'running'; seconds: number }
  // `lines`: why it failed; for a finished video, what to know about it.
  | { state: 'finished'; result: 'done' | 'stopped' | 'failed'; lines: string[] };
