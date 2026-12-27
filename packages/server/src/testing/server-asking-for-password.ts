// A stand-in for a PostgreSQL that wants a password. The test cluster trusts every connection,
// so it never asks. This one goes as far as the driver needs to notice that it has none.
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

const ASK_FOR_SCRAM = 10;
const CONTINUE_SCRAM = 11;

export async function startServerAskingForPassword(): Promise<{ url: string; stop(): Promise<void> }> {
  const server = createServer((socket) => {
    socket.on('error', () => {}); // The driver hangs up.
    socket.once('data', () => {
      socket.write(authenticationMessage(ASK_FOR_SCRAM, 'SCRAM-SHA-256\0\0'));
      socket.once('data', () => socket.write(authenticationMessage(CONTINUE_SCRAM, 'r=nonce,s=c2FsdA==,i=4096')));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { url: `postgresql://nobody@127.0.0.1:${port}/none`, stop };
}

// The protocol's Authentication messages: 'R', the length (which counts its own 4 bytes), the
// kind, then what belongs to that kind.
function authenticationMessage(kind: number, content: string): Buffer {
  const body = Buffer.from(content);
  const numbers = Buffer.alloc(8);
  numbers.writeInt32BE(body.length + 8, 0);
  numbers.writeInt32BE(kind, 4);
  return Buffer.concat([Buffer.from('R'), numbers, body]);
}
