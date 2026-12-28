// The words of every mail that Briefrender sends. All of them are about something the person has
// going on; advertising has other rules (consent, unsubscribing) and does not belong here.
import type { EmailContent } from './email-types.ts';

// Names come from people. A long one would fill the subject.
const LONGEST_NAME = 80;

export function videoReadyEmail({ projectName, link }: { projectName: string; link: string }): EmailContent {
  const name = quoted(projectName);
  return write('video-ready', `Your video ${name} is ready`, {
    paragraphs: [`Your video ${name} is ready. You can watch it, change it and download it.`],
    button: { label: 'Open the video', link },
    closing: 'You get this mail because you started this video in Briefrender.',
  });
}

// `question` is one whole sentence that says what the person has to decide.
export function workNeedsYouEmail({ projectName, question, link }: { projectName: string; question: string; link: string }): EmailContent {
  const name = quoted(projectName);
  return write('work-needs-you', `${name} needs your answer`, {
    paragraphs: [`Work on ${name} has stopped and waits for you.`, question],
    button: { label: 'Answer', link },
    closing: 'Nothing goes on, and nothing more is paid for, until you answer.',
  });
}

export interface Invitation {
  workspaceName: string;
  invitedBy: string;
  role: 'owner' | 'admin' | 'member';
  // Secret: it lets its reader join.
  link: string;
  expiresAt: Date;
}

const ROLE_WORDS = { owner: 'an owner', admin: 'an admin', member: 'a member' };

export function invitationEmail({ workspaceName, invitedBy, role, link, expiresAt }: Invitation): EmailContent {
  const name = quoted(withoutLinks(workspaceName));
  const inviter = shortened(withoutLinks(invitedBy));
  const lastDay = expiresAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return write('invitation', `${inviter} invites you to ${name} on Briefrender`, {
    paragraphs: [`${inviter} invites you to join ${name} on Briefrender as ${ROLE_WORDS[role]}.`, `The invitation is good until ${lastDay}. Sign in with this email address to accept it.`],
    button: { label: 'See the invitation', link },
    closing: 'If you did not expect this, you can ignore this mail. Nothing happens unless you accept.',
  });
}

interface Letter {
  paragraphs: string[];
  button: { label: string; link: string };
  closing: string;
}

function write(kind: string, subject: string, { paragraphs, button, closing }: Letter): EmailContent {
  if (!/^https?:\/\/[^\s]+$/.test(button.link)) {
    throw new Error('The link in a mail must be a whole web address.');
  }
  const text = [...paragraphs, `${button.label}: ${button.link}`, closing].join('\n\n');
  return { kind, subject, text, html: page(paragraphs, button, closing) };
}

// Mail programs know only old HTML, so the styles stand in each element.
function page(paragraphs: string[], button: Letter['button'], closing: string): string {
  const lines = paragraphs.map((paragraph) => `<p style="margin:0 0 16px">${escapeHtml(paragraph)}</p>`);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Briefrender</title></head>
<body style="margin:0;padding:32px 16px;background:#ffffff;color:#1a1a1a;font:16px/1.5 -apple-system,'Segoe UI',Arial,sans-serif">
<div style="max-width:520px;margin:0 auto">
<p style="margin:0 0 24px;font-weight:600">Briefrender</p>
${lines.join('\n')}
<p style="margin:24px 0"><a href="${escapeHtml(button.link)}" style="display:inline-block;padding:12px 20px;border-radius:6px;background:#1a1a1a;color:#ffffff;text-decoration:none">${escapeHtml(button.label)}</a></p>
<p style="margin:0;color:#5c5c5c;font-size:14px">${escapeHtml(closing)}</p>
</div>
</body>
</html>
`;
}

function quoted(name: string): string {
  return `“${shortened(name)}”`;
}

// Mail programs turn anything that looks like an address into a link. In an invitation a stranger
// chose the names, and "Act now at evil.example" must not become one in a mail from us.
function withoutLinks(name: string): string {
  return withoutTurns(name).replaceAll('://', ' ').replace(/\.(?=\p{L}{2})/gu, '. ');
}

// Without the unseen characters that turn the direction of the text around: they can make a name read
// as something else, and hide an address from the check above.
function withoutTurns(name: string): string {
  return name.replace(/\p{Bidi_Control}/gu, '');
}

// On one line, because a line break in a subject could begin another header.
function shortened(name: string): string {
  const oneLine = withoutTurns(name).replace(/[\s\p{Cc}]+/gu, ' ').trim();
  const letters = [...oneLine];
  return letters.length <= LONGEST_NAME ? oneLine : `${letters.slice(0, LONGEST_NAME - 1).join('')}…`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
