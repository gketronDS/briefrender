// How good is a check itself? We show it narrations that a person has marked right or wrong and
// count four things. The same counts serve every check that says "this is wrong": the fact check
// today, an AI judge later.
export interface CheckedExample {
  isWrong: boolean;
  // `not_looked`: the check had nothing to compare, so its silence says nothing.
  answer: 'flagged' | 'not_flagged' | 'not_looked';
}

export interface CheckerQuality {
  wrong: number;
  wrongFlagged: number;
  right: number;
  rightFlagged: number;
  notLooked: number;
  // Of the wrong ones, how many does it catch?
  recall: number | null;
  // Of the right ones, how many does it stop for nothing?
  falsePositiveRate: number | null;
  // When it raises its hand, how often is it right? This depends on how many wrong ones the
  // examples hold, so read precisionWhen as well.
  precision: number | null;
}

export function checkerQuality(examples: readonly CheckedExample[]): CheckerQuality {
  const wrong = examples.filter((example) => example.isWrong);
  const right = examples.filter((example) => !example.isWrong);
  const wrongFlagged = flaggedCount(wrong);
  const rightFlagged = flaggedCount(right);
  return {
    wrong: wrong.length,
    wrongFlagged,
    right: right.length,
    rightFlagged,
    notLooked: examples.filter((example) => example.answer === 'not_looked').length,
    recall: shareOf(wrongFlagged, wrong.length),
    falsePositiveRate: shareOf(rightFlagged, right.length),
    precision: shareOf(wrongFlagged, wrongFlagged + rightFlagged),
  };
}

// Precision for another mix: a test set made of errors holds more of them than real narrations
// should, and the rarer the errors, the more of the alarms are false.
export function precisionWhen(shareWrong: number, quality: CheckerQuality): number | null {
  const { recall, falsePositiveRate } = quality;
  if (recall === null || falsePositiveRate === null) {
    return null;
  }
  const trueAlarms = shareWrong * recall;
  return shareOf(trueAlarms, trueAlarms + (1 - shareWrong) * falsePositiveRate);
}

// Where the real share probably lies when only a few examples were counted (95%, by Wilson).
export function likelyShare(count: number, total: number): { lowest: number; highest: number } | null {
  if (total === 0) {
    return null;
  }
  const z = 1.96;
  const share = count / total;
  const middle = share + (z * z) / (2 * total);
  const reach = z * Math.sqrt((share * (1 - share)) / total + (z * z) / (4 * total * total));
  const scale = 1 + (z * z) / total;
  return { lowest: Math.max(0, (middle - reach) / scale), highest: Math.min(1, (middle + reach) / scale) };
}

function flaggedCount(examples: readonly CheckedExample[]): number {
  return examples.filter((example) => example.answer === 'flagged').length;
}

// Null rather than 0 or 1: with nothing to divide by there is no answer.
function shareOf(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}
