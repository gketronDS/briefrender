// What the operations need from the outside world, passed in by whoever runs them, so tests can
// choose the time and the ids.

export interface Clock {
  now(): Date;
}

export interface IdSource {
  newId(): string;
}
