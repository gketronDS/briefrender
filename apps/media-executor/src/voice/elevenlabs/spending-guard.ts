// Holds a paid voice run to the number of requests and characters its owner approved. The check
// comes before each request, so a refused one never leaves the machine. There is one request at
// a time, and every request counts in full, whether or not it was answered.
export interface ApprovedSpeech {
  maxRequests: number;
  maxCharacters: number;
}

export interface SpeechGuard {
  // Null when the request may be sent, and it is then counted; otherwise why it may not.
  reserve(characters: number): string | null;
  // Refuses every later request. The first reason is kept.
  stop(reason: string): void;
  isStopped(): boolean;
  readCount(): { requestsSent: number; charactersSent: number };
}

function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

export function createSpeechGuard(approved: ApprovedSpeech): SpeechGuard {
  // Any comparison with NaN is false, so an unusable limit would let everything through.
  if (!isCount(approved.maxRequests) || !isCount(approved.maxCharacters)) {
    throw new Error('The approved requests and characters must be whole numbers of 0 or more.');
  }
  let requestsSent = 0;
  let charactersSent = 0;
  let stoppedBecause: string | null = null;

  function reserve(characters: number): string | null {
    if (stoppedBecause !== null) {
      return stoppedBecause;
    }
    const fitsApproval = isCount(characters) && requestsSent + 1 <= approved.maxRequests && charactersSent + characters <= approved.maxCharacters;
    if (!fitsApproval) {
      return `the approval covers ${approved.maxRequests} requests and ${approved.maxCharacters} characters, and this request would pass it`;
    }
    requestsSent += 1;
    charactersSent += characters;
    return null;
  }

  return {
    reserve,
    stop(reason) {
      stoppedBecause ??= reason;
    },
    isStopped: () => stoppedBecause !== null,
    readCount: () => ({ requestsSent, charactersSent }),
  };
}
