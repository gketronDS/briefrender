// The two cookies of the app with accounts. No script can read them, and another site cannot make
// the browser send them along with a change (SameSite).
import type { IncomingMessage, ServerResponse } from 'node:http';

export type CookieName = 'session' | 'question';

export interface Cookies {
  read(request: IncomingMessage, name: CookieName): string | null;
  set(response: ServerResponse, name: CookieName, value: string, seconds: number): void;
  clear(response: ServerResponse, name: CookieName): void;
}

// `__Host-` makes the browser take the cookie only over https, and only from this very host: a
// neighbour such as blog.example.com cannot put its own in the place. Plain http has no such thing;
// it is used on this computer only.
export function createCookies(isHttps: boolean): Cookies {
  const prefix = isHttps ? '__Host-briefrender-' : 'briefrender-';

  function read(request: IncomingMessage, name: CookieName): string | null {
    const start = `${prefix}${name}=`;
    const cookie = (request.headers.cookie ?? '').split(';').map((one) => one.trim()).find((one) => one.startsWith(start));
    const value = cookie?.slice(start.length) ?? '';
    return value === '' ? null : value;
  }

  // 'lax' and not 'strict': coming back from the sign-in service, or from a link in a mail, starts
  // at another site, and the browser must bring the cookie then.
  function set(response: ServerResponse, name: CookieName, value: string, seconds: number): void {
    const secure = isHttps ? '; Secure' : '';
    response.appendHeader('set-cookie', `${prefix}${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure}`);
  }

  return { read, set, clear: (response, name) => set(response, name, '', 0) };
}
