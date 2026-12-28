// Whether a service can be used now.
import { connect } from 'node:net';
import type { LocalService } from './services.ts';

const ANSWER_LIMIT_MS = 5_000;
// The first message of PostgreSQL's protocol that needs no name and no password: "may we speak
// encrypted?". Its two numbers are its length and its code.
const ENCRYPTION_QUESTION = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

export async function answers(service: Pick<LocalService, 'address' | 'speaks'>, stop: AbortSignal): Promise<boolean> {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(ANSWER_LIMIT_MS)]);
  return service.speaks === 'http' ? await answersHttp(service.address, signal) : await answersPostgres(service.address, signal);
}

async function answersHttp(address: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(address, { redirect: 'manual', signal });
    await response.body?.cancel();
    // 5xx: the server is there but not ready.
    return response.status < 500;
  } catch {
    return false;
  }
}

// An open port alone proves nothing: Docker opens it before the server in the container listens.
function answersPostgres(address: string, signal: AbortSignal): Promise<boolean> {
  const { hostname, port } = new URL(`postgresql://${address}`);
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: Number(port), signal });
    const finish = (isThere: boolean) => {
      socket.destroy();
      resolve(isThere);
    };
    socket.once('connect', () => socket.write(ENCRYPTION_QUESTION));
    // S for yes, N for no.
    socket.once('data', (reply) => finish(['S', 'N'].includes(reply.toString('latin1', 0, 1))));
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
  });
}
