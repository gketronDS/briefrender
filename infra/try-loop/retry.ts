// When to try something again that failed: after 2 rounds of the loop, then 4, 8 and so on.
// With a look every 10 seconds that is after 20, 40 and 80 seconds.
export class Retry {
  private failureCount = 0;
  private roundsLeft = 0;

  get failures(): number {
    return this.failureCount;
  }

  noteFailure(): void {
    this.failureCount += 1;
    this.roundsLeft = 2 ** this.failureCount;
  }

  // To be asked once in each round.
  isDue(): boolean {
    this.roundsLeft -= 1;
    return this.roundsLeft <= 0;
  }

  clear(): void {
    this.failureCount = 0;
    this.roundsLeft = 0;
  }
}
