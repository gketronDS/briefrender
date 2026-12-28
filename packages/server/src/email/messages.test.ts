import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invitationEmail, videoReadyEmail, workNeedsYouEmail } from './messages.ts';

const LINK = 'https://app.example.com/projects/1/?a=1&b=2';

test('says that a video is ready, with a link to it', () => {
  const mail = videoReadyEmail({ projectName: 'Quarterly results', link: LINK });
  assert.equal(mail.kind, 'video-ready');
  assert.equal(mail.subject, 'Your video “Quarterly results” is ready');
  assert.match(mail.text, /Quarterly results/);
  assert.ok(mail.text.includes(LINK));
  assert.ok(mail.html.includes('href="https://app.example.com/projects/1/?a=1&amp;b=2"'));
});

test('says what work waits for', () => {
  const mail = workNeedsYouEmail({ projectName: 'Quarterly results', question: 'Approve the cost of sending two requests again.', link: LINK });
  assert.equal(mail.subject, '“Quarterly results” needs your answer');
  assert.match(mail.text, /Approve the cost/);
  assert.match(mail.html, /Approve the cost/);
});

test('invites a person, says as what, and until when', () => {
  const mail = invitationEmail({ workspaceName: 'Acme', invitedBy: 'Ada', role: 'admin', link: LINK, expiresAt: new Date('2027-01-04T10:00:00Z') });
  assert.equal(mail.subject, 'Ada invites you to “Acme” on Briefrender');
  assert.match(mail.text, /as an admin/);
  assert.match(mail.text, /4 January 2027/);
  assert.match(mail.text, /did not expect/);
});

test('names that people chose stay text', () => {
  const mail = videoReadyEmail({ projectName: '<img src=x onerror=alert(1)>"&', link: LINK });
  assert.doesNotMatch(mail.html, /<img/);
  assert.match(mail.html, /&lt;img src=x onerror=alert\(1\)&gt;&quot;&amp;/);
});

test('a name cannot add a header or fill the subject', () => {
  const mail = videoReadyEmail({ projectName: `one\r\nBcc: eve@example.com ${'x'.repeat(300)}`, link: LINK });
  assert.doesNotMatch(mail.subject, /[\r\n]/);
  assert.ok(mail.subject.length < 130);
});

test('only a web address becomes a link', () => {
  for (const link of ['javascript:alert(1)', '/projects/1', 'ftp://example.com']) {
    assert.throws(() => videoReadyEmail({ projectName: 'A', link }), /web address/);
  }
});
