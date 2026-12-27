// Decides which presses of the button that spends money count: only one that both starts and ends
// while the button is on. Looking at the end alone is not enough, because a finger or a key can go
// down before the button is on and stay down until it is.
//
// Every time is an event's timeStamp or performance.now(): they run on the same clock.
export interface PressGuard {
  turnOn(now: number): void;
  turnOff(): void;
  // A finger, a mouse button or a key goes down on the button.
  start(now: number): void;
  // The click that ends a press. True when it counts. byPointer: a finger or a mouse made the click.
  end(now: number, byPointer: boolean): boolean;
}

export function makePressGuard(): PressGuard {
  // Null while the button is off.
  let onSince: number | null = null;
  let startedAt: number | null = null;
  return {
    turnOn: (now) => (onSince = now),
    turnOff: () => (onSince = null),
    start: (now) => (startedAt = now),
    end: (now, byPointer) => {
      // The browser gives a tap's click to whatever is under the finger when it is lifted. If the page
      // moved meanwhile, that is this button, although the finger went down on something else.
      if (byPointer && startedAt === null) {
        return false;
      }
      // A screen reader or voice control may click without a press: that starts and ends at once.
      const start = startedAt ?? now;
      startedAt = null;
      return onSince !== null && start >= onSince;
    },
  };
}
