// A stand-in for a PostgreSQL that has just crashed and is starting again. It answers every
// connection with the error a real one gives then: 57P03, "cannot connect now".
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

export async function startServerThatIsStartingUp(): Promise<{ url: string; stop(): Promise<void> }> {
  const server = createServer((socket) => {
    socket.on('error', () => {}); // The driver may hang up first.
    socket.once('data', () => socket.end(errorMessage()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const stop = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { url: `postgresql://nobody@127.0.0.1:${port}/none`, stop };
}

// The protocol's ErrorResponse: 'E', the length (which counts its own 4 bytes), then fields of
// one letter and a text ending in a zero byte, and a last zero byte.
function errorMessage(): Buffer {
  const fields = Buffer.from('SFATAL\0C57P03\0Mthe database system is starting up\0\0');
  const length = Buffer.alloc(4);
  length.writeInt32BE(fields.length + 4);
  return Buffer.concat([Buffer.from('E'), length, fields]);
}
