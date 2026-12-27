// Why a voice track cannot be made or used: one typed issue per problem, each with one plain
// sentence, in the style of packages/render/src/render-issues.ts.
import { LONG_TEXT, printableSentence, quoted } from '../../../../packages/contracts/src/printable-text.ts';
import { audioTooLong, cameraTimesInvalid, MAX_SCENES } from '../../../../packages/render/src/render-issues.ts';

export type VoiceIssueCode =
  | 'voice_file_invalid'
  | 'unknown_scene'
  | 'narration_changed'
  | 'narration_without_audio'
  | 'clip_unsafe_path'
  | 'clip_outside_job_folder'
  | 'clip_missing'
  | 'clip_changed'
  | 'clip_unsupported'
  | 'clip_too_big'
  | 'clip_unreadable'
  | 'clip_not_measured'
  | 'clip_not_supplied'
  | 'several_clips_supplied'
  | 'audio_too_long'
  | 'camera_times_invalid'
  | 'no_narration'
  | 'too_many_scenes'
  | 'scene_id_unusable'
  | 'planned_length_unusable'
  | 'voice_folder_outside'
  | 'voice_name_invalid'
  | 'ffprobe_missing'
  | 'ffprobe_unusable'
  | 'say_missing'
  | 'say_failed'
  | 'clip_not_saved'
  | 'paid_clip_unusable'
  | 'folder_not_writable'
  | 'own_recording_missing'
  | 'recording_for_other_words'
  | 'takes_file_unusable'
  | 'narration_too_long_to_speak'
  | 'speech_failed';

export interface VoiceIssue {
  code: VoiceIssueCode;
  // The scene the issue is about, or null when it stops the whole run.
  sceneId: string | null;
  message: string;
}

// Ends every refusal of the render command: what is recorded no longer fits, so it is made again.
const RUN_VOICE_AGAIN = 'run the voice command again, or render with --no-voice.';

function shorten(text: string): string {
  return quoted(text, LONG_TEXT);
}

function sceneIssue(code: VoiceIssueCode, sceneId: string, sentence: string): VoiceIssue {
  return { code, sceneId, message: `Scene ${shorten(sceneId)}: ${sentence}` };
}

function wholeRunIssue(code: VoiceIssueCode, message: string): VoiceIssue {
  return { code, sceneId: null, message };
}

export function voiceFileInvalid(reason: string): VoiceIssue {
  return wholeRunIssue('voice_file_invalid', `voice.json is not a voice file (${reason}); ${RUN_VOICE_AGAIN}`);
}

export function unknownScene(sceneId: string): VoiceIssue {
  return sceneIssue('unknown_scene', sceneId, `voice.json has audio for it, but plan.json has no such scene; ${RUN_VOICE_AGAIN}`);
}

export function narrationChanged(sceneId: string): VoiceIssue {
  return sceneIssue('narration_changed', sceneId, `its narration has changed since its audio was made; ${RUN_VOICE_AGAIN}`);
}

export function narrationWithoutAudio(sceneId: string): VoiceIssue {
  return sceneIssue('narration_without_audio', sceneId, `it has narration but no audio; ${RUN_VOICE_AGAIN}`);
}

export function clipUnsafePath(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_unsafe_path', sceneId, `its audio file ${shorten(file)} is not a path inside the job folder, so it was not read; ${RUN_VOICE_AGAIN}`);
}

export function clipOutsideJobFolder(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_outside_job_folder', sceneId, `its audio file ${shorten(file)} leads outside the job folder, so it was not read; put the file itself there, then ${RUN_VOICE_AGAIN}`);
}

export function clipMissing(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_missing', sceneId, `its audio file ${shorten(file)} is missing; ${RUN_VOICE_AGAIN}`);
}

export function clipChanged(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_changed', sceneId, `its audio file ${shorten(file)} is not the one voice.json records; ${RUN_VOICE_AGAIN}`);
}

export function clipUnsupported(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_unsupported', sceneId, `its audio file ${shorten(file)} is not a .wav, .m4a, .mp3 or .aiff file; ${RUN_VOICE_AGAIN}`);
}

export function clipTooBig(sceneId: string, file: string, maxBytes: number): VoiceIssue {
  return sceneIssue('clip_too_big', sceneId, `its audio file ${shorten(file)} is larger than ${maxBytes / 1_000_000} MB; use a smaller file.`);
}

export function clipUnreadable(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_unreadable', sceneId, `the length of its audio file ${shorten(file)} cannot be measured; use a sound file whose format matches its name.`);
}

// About ffprobe or the moment, not about the file: it may be a good one.
export function clipNotMeasured(sceneId: string, file: string, reason: string): VoiceIssue {
  return sceneIssue('clip_not_measured', sceneId, `the length of its audio file ${shorten(file)} could not be measured this time (ffprobe: ${reason}). Run the command again.`);
}

export function clipCannotBeRead(sceneId: string, file: string, errorCode: string): VoiceIssue {
  return sceneIssue('clip_unreadable', sceneId, `its audio file ${shorten(file)} cannot be read (${errorCode}); check that you may read it.`);
}

// Not a refusal: the voice and render commands print it and go on.
export function damageWarning(sceneId: string, file: string): string {
  return (
    `Warning: scene ${shorten(sceneId)}: its audio file ${shorten(file)} may be damaged ` +
    '(its stated length does not match its sound, or part of it cannot be decoded); listen to it, as some narration may be missing.'
  );
}

export function clipNotSupplied(sceneId: string): VoiceIssue {
  return sceneIssue('clip_not_supplied', sceneId, `no audio was supplied; put it in the job folder as voice/${sceneId}.wav, .m4a, .mp3 or .aiff.`);
}

export function recordingTypeUnsupported(sceneId: string, file: string): VoiceIssue {
  return sceneIssue('clip_unsupported', sceneId, `its recording ${shorten(file)} cannot be used; supply a .wav, .m4a, .mp3 or .aiff file named like voice/${sceneId}.wav, with the same capital and small letters.`);
}

export function severalClipsSupplied(sceneId: string, files: string[]): VoiceIssue {
  return sceneIssue('several_clips_supplied', sceneId, `more than one audio file was supplied (${files.join(', ')}); keep one.`);
}

export function clipTooLong(sceneId: string, durationMs: number | null): VoiceIssue {
  return { code: 'audio_too_long', sceneId, message: audioTooLong(sceneId, durationMs).message };
}

// The same refusal as the render command's, so a plan that render cannot time is not voiced.
export function movesDoNotFit(sceneId: string): VoiceIssue {
  return { code: 'camera_times_invalid', sceneId, message: cameraTimesInvalid(sceneId).message };
}

export function noNarration(): VoiceIssue {
  return wholeRunIssue('no_narration', 'No scene in plan.json has any narration, so there is nothing to speak.');
}

export function tooManyScenes(sceneCount: number): VoiceIssue {
  return wholeRunIssue('too_many_scenes', `The plan has ${sceneCount} scenes; at most ${MAX_SCENES} can be rendered in one video, so no audio was made.`);
}

export function sceneIdUnusable(sceneId: string): VoiceIssue {
  return sceneIssue('scene_id_unusable', sceneId, 'its id cannot name an audio file (it is used twice, or has characters other than letters, digits, _ and -); run the plan step again.');
}

export function plannedLengthUnusable(sceneId: string): VoiceIssue {
  return sceneIssue('planned_length_unusable', sceneId, 'its planned length is not between 0 and 120 seconds, so no silence can be written for it; run the plan step again.');
}

export function voiceFolderOutside(): VoiceIssue {
  return wholeRunIssue('voice_folder_outside', 'The voice folder leads outside the job folder, so nothing was written; remove that link.');
}

export function voiceNameInvalid(voice: string): VoiceIssue {
  return wholeRunIssue('voice_name_invalid', `The voice name ${shorten(voice)} cannot be used; use 1 to 64 letters, digits, spaces, and ( ) _ or -, starting with a letter or digit.`);
}

export function ffprobeMissing(): VoiceIssue {
  return wholeRunIssue('ffprobe_missing', 'ffprobe was not found, so audio cannot be measured; it comes with FFmpeg, so install FFmpeg or put ffprobe on PATH.');
}

export function ffprobeUnusable(reason: string): VoiceIssue {
  return wholeRunIssue('ffprobe_unusable', `ffprobe does not work here (${reason}), so audio cannot be measured; it comes with FFmpeg, so install FFmpeg again or put a working ffprobe on PATH.`);
}

export function sayMissing(): VoiceIssue {
  return wholeRunIssue('say_missing', 'The say program was not found; it comes only with macOS, so use --driver files with your own recordings on this machine.');
}

export function sayFailed(sceneId: string, reason: string): VoiceIssue {
  return sceneIssue('say_failed', sceneId, `the say program did not make its audio (${shorten(reason)}).`);
}

export function clipNotSaved(sceneId: string): VoiceIssue {
  return sceneIssue('clip_not_saved', sceneId, 'it has no saved ElevenLabs audio for its narration as it stands now.');
}

// The usual advice for a clip (use another file) does not fit one that was paid for.
export function paidClipUnusable(sceneId: string, file: string, reason: string): VoiceIssue {
  return sceneIssue(
    'paid_clip_unusable',
    sceneId,
    `its ElevenLabs audio ${shorten(file)} was paid for but cannot be used, because ${reason}. ` +
      `Record the scene yourself as voice/${sceneId}.wav, or change its narration, or delete that file; the last two mean paying for the scene again.`,
  );
}

// Adds to clipNotMeasured what the owner of a paid clip needs to know.
export function paidClipNotMeasured(issue: VoiceIssue): VoiceIssue {
  return { ...issue, message: `${issue.message} This audio was paid for and is kept; the scene is not sent again.` };
}

// A person's recording is never replaced by a made voice, also not when its file has gone.
export function ownRecordingMissing(sceneId: string, file: string): VoiceIssue {
  return sceneIssue(
    'own_recording_missing',
    sceneId,
    `voice.json says that it uses your own recording ${shorten(file)}, which is not there; put it back, or delete voice.json to have this scene spoken (audio already paid for is kept).`,
  );
}

export function recordingForOtherWords(sceneId: string, file: string): VoiceIssue {
  return sceneIssue(
    'recording_for_other_words',
    sceneId,
    `its recording ${shorten(file)} was made for other words than the scene has now; record it again, or choose that take again on the script editor's page if it still fits.`,
  );
}

// `problem` is the sentence of takes.ts.
export function takesFileUnusable(problem: string): VoiceIssue {
  return wholeRunIssue('takes_file_unusable', problem);
}

export function narrationTooLongToSpeak(sceneId: string, characters: number, maxCharacters: number): VoiceIssue {
  return sceneIssue(
    'narration_too_long_to_speak',
    sceneId,
    `its narration has ${characters} characters; more than ${maxCharacters} would last longer than the 120 seconds one scene may have. Shorten it.`,
  );
}

export function clipSavedElsewhere(sceneId: string, file: string, reason: string): VoiceIssue {
  return sceneIssue(
    'folder_not_writable',
    sceneId,
    `its paid audio is safe in ${shorten(file)}, because voice/elevenlabs/ could not be written (${reason}). ` +
      'Nothing more was sent. Free some space or repair that folder, then run the command again; this scene is not sent again.',
  );
}

export function clipSavedWithoutRecord(sceneId: string, file: string, reason: string): VoiceIssue {
  return sceneIssue(
    'folder_not_writable',
    sceneId,
    `its paid audio is saved in ${shorten(file)}, but the times of its words could not be (${reason}), so its captions will follow the word count. ` +
      'Nothing more was sent. Free some space, then run the command again; this scene is not sent again.',
  );
}

export function speechFailed(sceneId: string, reason: string, mayBeBilled: boolean): VoiceIssue {
  const billing = mayBeBilled
    ? 'It is not known whether this request was billed; check your ElevenLabs usage before you run this again.'
    : 'A refused request is not normally billed.';
  return sceneIssue('speech_failed', sceneId, `no audio was saved: ${printableSentence(reason)}. ${billing}`);
}
