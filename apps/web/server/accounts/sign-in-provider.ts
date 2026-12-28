// The service that knows who someone is, such as Clerk. It keeps the passwords, sends the codes and
// shows its own pages; Briefrender only asks it "who was that?". The questions follow OpenID Connect,
// a standard that nearly every such service speaks, so changing the service means changing three
// settings. Nothing outside this file knows about the service.
import * as oidc from 'openid-client';
import type { ProvidedIdentity } from '../../../../packages/server/src/accounts/sign-in.ts';

export interface ProviderSettings {
  // The address of the service, such as https://clerk.example.com.
  issuer: string;
  clientId: string;
  clientSecret: string;
}

// What the browser keeps while the person is at the service. Both are random and used once: `state`
// ties the answer to this browser, and `verifier` ties the service's code to this question.
export interface SignInQuestion {
  state: string;
  verifier: string;
}

export interface SignInProvider {
  // Where to send the browser. `returnAddress` is where the service sends it back to.
  ask(returnAddress: string): Promise<SignInQuestion & { address: URL }>;
  // `answered` is the address the browser came back to. Throws a SignInFailed when it does not hold.
  readAnswer(answered: URL, question: SignInQuestion): Promise<ProvidedIdentity>;
}

export class SignInFailed extends Error {
  // Short, for the terminal: a code of the library or the service, never a secret.
  readonly detail: string;

  constructor(detail: string) {
    super('The sign-in service did not confirm who you are.');
    this.name = 'SignInFailed';
    this.detail = detail;
  }
}

const SCOPES = 'openid profile email';
const ANSWER_LIMIT_SECONDS = 10;

// The service is asked for its addresses at the first sign-in and not at the start, so that the app
// starts, and people who are signed in go on, while the service is down.
export function connectProvider(settings: ProviderSettings): SignInProvider {
  const issuer = new URL(settings.issuer);
  let found: Promise<oidc.Configuration> | null = null;

  function configuration(): Promise<oidc.Configuration> {
    // By itself the library trusts the connection to the service and leaves the signature unchecked.
    const execute = [oidc.enableNonRepudiationChecks];
    // The library refuses http. Only the pretend service on this computer uses it.
    if (issuer.protocol === 'http:' && issuer.hostname === '127.0.0.1') {
      execute.push(oidc.allowInsecureRequests);
    }
    found ??= oidc.discovery(issuer, settings.clientId, settings.clientSecret, undefined, { execute, timeout: ANSWER_LIMIT_SECONDS }).catch((error: unknown) => {
      // The next person tries again.
      found = null;
      throw failed(error);
    });
    return found;
  }

  async function ask(returnAddress: string): Promise<SignInQuestion & { address: URL }> {
    const service = await configuration();
    const state = oidc.randomState();
    const verifier = oidc.randomPKCECodeVerifier();
    const address = oidc.buildAuthorizationUrl(service, {
      redirect_uri: returnAddress,
      scope: SCOPES,
      state,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    return { address, state, verifier };
  }

  async function readAnswer(answered: URL, { state, verifier }: SignInQuestion): Promise<ProvidedIdentity> {
    const service = await configuration();
    try {
      // Checks the state, the code, and the signature, issuer, audience and age of the answer.
      const tokens = await oidc.authorizationCodeGrant(service, answered, { expectedState: state, pkceCodeVerifier: verifier, idTokenExpected: true });
      const subject = tokens.claims()?.sub ?? '';
      // Asked for apart, because not every service puts the address into the token. The tokens are
      // then dropped: nothing else is ever asked in the person's name.
      const person = await oidc.fetchUserInfo(service, tokens.access_token, subject);
      return {
        issuer: service.serverMetadata().issuer,
        subject,
        email: person.email ?? '',
        isEmailVerified: isConfirmed(person.email_verified),
        name: person.name ?? null,
      };
    } catch (error) {
      throw failed(error);
    }
  }

  return { ask, readAnswer };
}

// The standard says true or false. Some services write it as text.
export function isConfirmed(emailVerified: unknown): boolean {
  return emailVerified === true || emailVerified === 'true';
}

function failed(error: unknown): SignInFailed {
  const { code, error: serviceCode } = error as { code?: unknown; error?: unknown };
  const parts = [code, serviceCode].filter((part) => typeof part === 'string');
  return new SignInFailed(parts.length > 0 ? parts.join(' ') : 'no reason given');
}
