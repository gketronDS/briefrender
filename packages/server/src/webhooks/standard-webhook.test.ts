import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signStandardWebhook, verifyStandardWebhook } from './standard-webhook.ts';

// The example that Svix publishes, so this is checked against their arithmetic and not only ours.
const SECRET = 'whsec_plJ3nmyCDGBKInavdOK15jsl';
const BODY = Buffer.from('{"event_type":"ping","data":{"success":true}}');
const HEADERS = {
  'svix-id': 'msg_loFOjxBNrRLzqYUf',
  'svix-timestamp': '1731705121',
  'svix-signature': 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=',
};
const NOW = new Date(1731705121_000);
const OTHER_SECRET = `whsec_${Buffer.from('another-secret-not-real').toString('base64')}`;

const verify = verifyStandardWebhook([SECRET]);

test('accepts the published example', () => {
  assert.deepEqual(verify({ body: BODY, headers: HEADERS, now: NOW }), { eventId: 'msg_loFOjxBNrRLzqYUf', eventType: 'unknown' });
});

test('names the type of an event', () => {
  const body = Buffer.from('{"type":"email.delivered"}');
  const headers = signStandardWebhook(SECRET, 'msg_1', NOW, body);
  assert.deepEqual(verify({ body, headers, now: NOW }), { eventId: 'msg_1', eventType: 'email.delivered' });
});

test('refuses a body that was changed, even by one space', () => {
  const body = Buffer.from('{"event_type": "ping","data":{"success":true}}');
  assert.equal(verify({ body, headers: HEADERS, now: NOW }), null);
});

test('refuses another id, because the id is what tells a repeat', () => {
  assert.equal(verify({ body: BODY, headers: { ...HEADERS, 'svix-id': 'msg_other' }, now: NOW }), null);
});

test('refuses a signature older or newer than five minutes', () => {
  for (const seconds of [-301, 301]) {
    assert.equal(verify({ body: BODY, headers: HEADERS, now: new Date(NOW.getTime() + seconds * 1000) }), null);
  }
  assert.notEqual(verify({ body: BODY, headers: HEADERS, now: new Date(NOW.getTime() + 299_000) }), null);
});

test('refuses a missing header and a time that is no number', () => {
  for (const name of Object.keys(HEADERS)) {
    assert.equal(verify({ body: BODY, headers: { ...HEADERS, [name]: undefined }, now: NOW }), null);
  }
  assert.equal(verify({ body: BODY, headers: { ...HEADERS, 'svix-timestamp': 'soon' }, now: NOW }), null);
});

test('one right signature among several is enough, and only version 1 counts', () => {
  const right = HEADERS['svix-signature'];
  const wrong = `v1,${Buffer.alloc(32).toString('base64')}`;
  assert.notEqual(verify({ body: BODY, headers: { ...HEADERS, 'svix-signature': `${wrong} ${right}` }, now: NOW }), null);
  assert.equal(verify({ body: BODY, headers: { ...HEADERS, 'svix-signature': right.replace('v1', 'v2') }, now: NOW }), null);
});

test('accepts the old and the new secret while one replaces the other', () => {
  const headers = signStandardWebhook(OTHER_SECRET, 'msg_2', NOW, BODY);
  assert.equal(verify({ body: BODY, headers, now: NOW }), null);
  assert.notEqual(verifyStandardWebhook([SECRET, OTHER_SECRET])({ body: BODY, headers, now: NOW }), null);
});

test('refuses a signed body that is not JSON', () => {
  const body = Buffer.from('hello');
  assert.equal(verify({ body, headers: signStandardWebhook(SECRET, 'msg_3', NOW, body), now: NOW }), null);
});

test('a secret that is empty, cut off or not base64 is a mistake in the settings, not a closed door', () => {
  for (const secret of ['', 'whsec_', 'whsec_%%%', 'whsec_A', 'whsec_c2hvcnQ=']) {
    assert.throws(() => verifyStandardWebhook([secret]), /webhook secret/);
  }
  assert.throws(() => verifyStandardWebhook([]), /webhook secret/);
});
