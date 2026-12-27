// What a repository's record covers and when it was made, in words a client could read. Days are
// UTC days, as in assess-delivery.ts, so the same file reads the same on every machine.
import type { Selection, TimeWindow } from '../../../../packages/contracts/src/repository-evidence.ts';
import { MONTHS } from './assess-delivery.ts';

const MAX_NUMBERS_SHOWN = 10;

// '24 December 2026 at 07:12 UTC'
export function describeMoment(timestamp: string): string {
  const hoursAndMinutes = new Date(timestamp).toISOString().slice(11, 16);
  const { day, month, year } = utcDay(timestamp);
  return `${day} ${month} ${year} at ${hoursAndMinutes} UTC`;
}

// Completes "the record covers ...".
export function describeCoverage(selection: Selection): string {
  switch (selection.kind) {
    case 'newest':
      return `the most recently updated pull requests, at most ${selection.count}`;
    case 'numbers':
      return describeNumbers(selection.numbers);
    case 'window':
      return `pull requests ${describeWindow(selection)}`;
  }
}

function describeNumbers(numbers: readonly number[]): string {
  return `only pull ${numbers.length === 1 ? 'request' : 'requests'} ${listNumbers(numbers)}`;
}

// '12', '12, 15 and 20', or the first ten 'and 2 more'.
export function listNumbers(numbers: readonly number[]): string {
  if (numbers.length === 1) {
    return `${numbers[0]}`;
  }
  const isTooLong = numbers.length > MAX_NUMBERS_SHOWN;
  const shown = numbers.slice(0, isTooLong ? MAX_NUMBERS_SHOWN : -1);
  const last = isTooLong ? `${numbers.length - MAX_NUMBERS_SHOWN} more` : numbers.at(-1);
  return `${shown.join(', ')} and ${last}`;
}

// 'from 21 to 24 December 2026', which follows a noun such as 'pull requests'.
export function describeWindow({ since, until }: TimeWindow): string {
  if (since === null) {
    return until === null ? 'of any day' : `up to ${fullDay(until)}`;
  }
  if (until === null) {
    return `from ${fullDay(since)} on`;
  }
  if (fullDay(since) === fullDay(until)) {
    return `of ${fullDay(since)}`;
  }
  return `from ${firstDay(since, until)} to ${fullDay(until)}`;
}

// The first day of a window without the parts that the last day says too: '21', '28 November'
// or '28 December 2025'.
function firstDay(since: string, until: string): string {
  const first = utcDay(since);
  const last = utcDay(until);
  if (first.year !== last.year) {
    return fullDay(since);
  }
  return first.month === last.month ? `${first.day}` : `${first.day} ${first.month}`;
}

// '24 December 2026'
export function fullDay(timestamp: string): string {
  const { day, month, year } = utcDay(timestamp);
  return `${day} ${month} ${year}`;
}

function utcDay(timestamp: string) {
  const date = new Date(timestamp);
  return { day: date.getUTCDate(), month: MONTHS[date.getUTCMonth()], year: date.getUTCFullYear() };
}
