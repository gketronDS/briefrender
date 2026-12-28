// What the browser keeps in a cookie while the person is at the sign-in service. It comes back from
// the browser, so it is read as carefully as any other request.
import { z } from 'zod';

const questionForm = z.strictObject({ state: z.string().min(20), verifier: z.string().min(43), returnTo: z.string() });
export type KeptQuestion = z.infer<typeof questionForm>;

export function writeQuestion(question: KeptQuestion): string {
  return Buffer.from(JSON.stringify(question)).toString('base64url');
}

export function readQuestion(written: string | null): KeptQuestion | null {
  try {
    const question = questionForm.parse(JSON.parse(Buffer.from(written ?? '', 'base64url').toString('utf8')));
    return { ...question, returnTo: pathToReturnTo(question.returnTo) };
  } catch {
    return null;
  }
}

// The page the person wanted, and '/' for anything that is no page of this app: a link must not be
// able to send someone on to another site after signing in. Browsers read '//' and '/\' as one.
export function pathToReturnTo(wanted: string | null): string {
  const isOwnPage = /^\/(new|account|join|projects\/[\w%.~-]+(\/|\/story)?)$/.test(wanted ?? '');
  return isOwnPage && wanted !== null ? wanted : '/';
}
