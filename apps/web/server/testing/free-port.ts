// A port for an app that has to know its own address before it starts, so that it cannot take 0.
import { createServer } from 'node:net';

// Below the numbers that Linux and macOS give to any connection by themselves (from 32768 and
// 49152). A port from there can be taken by a test that runs at the same time.
const LOWEST = 20_000;
const COUNT = 10_000;
const MOST_TRIES = 50;

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

// The port after it is free as well: the pretend sign-in service takes that one.
export async function findFreePort(): Promise<number> {
  for (let tries = 0; tries < MOST_TRIES; tries += 1) {
    const port = LOWEST + Math.floor(Math.random() * COUNT);
    if ((await isFree(port)) && (await isFree(port + 1))) {
      return port;
    }
  }
  throw new Error(`No free port was found in ${MOST_TRIES} tries.`);
}
