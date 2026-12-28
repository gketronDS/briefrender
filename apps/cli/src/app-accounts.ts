// The `app` command with accounts: reads the settings, opens the database, and starts the app that
// asks everyone to sign in. A setting that is missing stops it. It never goes on without sign-in.
import { mkdir, realpath } from 'node:fs/promises';
import { isIP } from 'node:net';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { ScriptServerStart } from '../../script-editor/server.ts';
import { startPretendService } from '../../web/server/accounts/pretend-service.ts';
import type { PretendService } from '../../web/server/accounts/pretend-service.ts';
import { startSignedInApp } from '../../web/server/accounts/signed-in-app.ts';
import type { SignedInAppOptions } from '../../web/server/accounts/signed-in-app.ts';
import { connectProvider } from '../../web/server/accounts/sign-in-provider.ts';
import type { ProviderSettings } from '../../web/server/accounts/sign-in-provider.ts';
import { fileSystemError } from './plan-files.ts';
import { connectDatabase, readProjectSettings } from './project-services.ts';

export type SignInWay = 'real' | 'pretend';

const ADDRESS_SETTING = 'BRIEFRENDER_APP_ADDRESS';
const ISSUER_SETTING = 'BRIEFRENDER_SIGN_IN_ISSUER';
const CLIENT_ID_SETTING = 'BRIEFRENDER_SIGN_IN_CLIENT_ID';
const CLIENT_SECRET_SETTING = 'BRIEFRENDER_SIGN_IN_CLIENT_SECRET';
const GUIDE = 'See docs/accounts.md.';

type Environment = Record<string, string | undefined>;
export interface SignInSettings {
  publicAddress: URL;
  provider: ProviderSettings;
}

// Only https: a session that travels in the open could be taken over by anyone on the way.
function readAddress(env: Environment, name: string): URL | { problem: string } {
  const written = env[name]?.trim() ?? '';
  if (written === '') {
    return { problem: `${name} is not set. ${GUIDE}` };
  }
  const address = URL.parse(written);
  const isPlain = address !== null && address.username === '' && address.password === '' && address.search === '' && address.hash === '';
  if (!isPlain || address.protocol !== 'https:' || isIP(address.hostname) !== 0) {
    return { problem: `${name} must be an address that starts with https://, and nothing else. ${GUIDE}` };
  }
  return address;
}

export function readSignInSettings(env: Environment): SignInSettings | { problem: string } {
  const publicAddress = readAddress(env, ADDRESS_SETTING);
  if ('problem' in publicAddress) {
    return publicAddress;
  }
  if (publicAddress.pathname !== '/') {
    return { problem: `${ADDRESS_SETTING} must not have a path. ${GUIDE}` };
  }
  const issuer = readAddress(env, ISSUER_SETTING);
  if ('problem' in issuer) {
    return issuer;
  }
  const [clientId = '', clientSecret = ''] = [CLIENT_ID_SETTING, CLIENT_SECRET_SETTING].map((name) => env[name]?.trim());
  if (clientId === '' || clientSecret === '') {
    return { problem: `${clientId === '' ? CLIENT_ID_SETTING : CLIENT_SECRET_SETTING} is not set. ${GUIDE}` };
  }
  return { publicAddress, provider: { issuer: issuer.href, clientId, clientSecret } };
}

export interface AppWithAccounts extends Omit<SignedInAppOptions, 'publicAddress' | 'services' | 'provider'> {
  way: SignInWay;
  env: Environment;
}

async function prepareSignIn(way: SignInWay, port: number, env: Environment): Promise<(SignInSettings & { service?: PretendService }) | { problem: string }> {
  if (way === 'real') {
    return readSignInSettings(env);
  }
  if (port === 0) {
    return { problem: 'With --pretend-sign-in the app needs a port of its own; leave --port out, or give another number than 0.' };
  }
  const publicAddress = new URL(`http://127.0.0.1:${port}`);
  // Beside the app's port and always the same: at another address it would be another service, and
  // everyone a new person after each start.
  const servicePort = port === 65_535 ? port - 1 : port + 1;
  let service: PretendService;
  try {
    service = await startPretendService({ port: servicePort, mayReturnTo: `${publicAddress.origin}/sign-in/done` });
  } catch (error) {
    return { problem: `The pretend sign-in service cannot use port ${servicePort} (${fileSystemError(error)?.code ?? 'no reason given'}). Choose another port for the app with --port; the service takes the one after it.` };
  }
  return { publicAddress, provider: service.settings, service };
}

export async function startAppWithAccounts({ way, env, videosFolder, ...options }: AppWithAccounts): Promise<ScriptServerStart> {
  const failed = (message: string): ScriptServerStart => ({ status: 'failed', messages: [message] });
  let folder: string;
  try {
    await mkdir(videosFolder, { recursive: true });
    folder = await realpath(videosFolder);
  } catch (error) {
    return failed(`Cannot use the videos folder ${printableSentence(videosFolder)} (${fileSystemError(error)?.code ?? 'unreadable'}).`);
  }
  const signIn = await prepareSignIn(way, options.port, env);
  if ('problem' in signIn) {
    return failed(signIn.problem);
  }
  const { publicAddress, provider, service } = signIn;
  const connected = await connectDatabase(readProjectSettings(env));
  if (connected.status === 'refused') {
    service?.close();
    return failed(connected.refusal.message);
  }
  const endAll = async (): Promise<void> => {
    service?.close();
    await connected.close();
  };
  const started = await startSignedInApp({ ...options, videosFolder: folder, publicAddress, services: connected.services, provider: connectProvider(provider) });
  if (started.status === 'failed') {
    await endAll();
    return started;
  }
  const { address, close } = started.server;
  return { status: 'listening', server: { address, close: (signal) => close(signal).finally(endAll) } };
}
