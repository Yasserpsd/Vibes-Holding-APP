// M365-3 «قبول / اعتذار من الإشعار». Run inside app/: node --test scripts/m365-contact-meet.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { ACTION_ACCEPT, ACTION_DECLINE, cleanQueue, CONTACT_CATEGORY, failureOutcome, KEEP_MS, queueWith, readPress } = await import('../src/lib/contactActionRules.ts');

const ID = '36b8ecea-8b8a-4bca-bdde-1fc0038cef43';
const OTHER = '9a1f0c52-0f0e-4f8e-9d55-0d3c6f1b2a77';
const data = { type: 'directory', screen: '/directory/requests', requestId: ID };
/** A response as the listener hands it (data already an object)… */
const heard = (actionIdentifier, over = data) => ({ actionIdentifier, notification: { request: { identifier: 'n-1', content: { data: over, categoryIdentifier: CONTACT_CATEGORY } } } });
/** …and as Android's background task hands it (Expo's data still a JSON string). */
const woken = (actionIdentifier, over = data) => ({ actionIdentifier, notification: { request: { identifier: 'n-1', content: { dataString: JSON.stringify(over) } } } });

test('M365-3 a pressed button names its request, from the listener and from the background task alike', () => {
  assert.deepEqual(readPress(heard(ACTION_ACCEPT)), { id: ID, accept: true, notificationId: 'n-1' });
  assert.deepEqual(readPress(heard(ACTION_DECLINE)), { id: ID, accept: false, notificationId: 'n-1' });
  assert.deepEqual(readPress(woken(ACTION_ACCEPT)), { id: ID, accept: true, notificationId: 'n-1' });
  assert.deepEqual(readPress(woken(ACTION_DECLINE)), { id: ID, accept: false, notificationId: 'n-1' });
});

test('M365-3 a plain tap, a silent push and anything malformed answer no request', () => {
  // The plain tap on the notification still opens the request: it is never read as an answer.
  assert.equal(readPress(heard('expo.modules.notifications.actions.DEFAULT')), null);
  assert.equal(readPress(heard(undefined)), null);
  assert.equal(readPress(heard('reply')), null);
  // A silent push wakes the same Android task with no action at all.
  assert.equal(readPress({ notification: null, data: { dataString: '{}' } }), null);
  for (const raw of [null, undefined, 'accept', 7, {}, { actionIdentifier: ACTION_ACCEPT }]) assert.equal(readPress(raw), null);
  // No request id, or one that is not an id: nothing is sent anywhere.
  assert.equal(readPress(heard(ACTION_ACCEPT, { screen: '/directory/requests' })), null);
  assert.equal(readPress(heard(ACTION_ACCEPT, { requestId: '../../admin/accounts/1/delete' })), null);
  assert.equal(readPress(woken(ACTION_ACCEPT, { requestId: 12 })), null);
  assert.equal(readPress({ actionIdentifier: ACTION_ACCEPT, notification: { request: { content: { dataString: '{not json' } } } }), null);
});

test('M365-3 the queue keeps one line per request and forgets what is old or malformed', () => {
  const now = 1_800_000_000_000;
  const first = queueWith([], { id: ID, accept: false }, now);
  // The task and the listener of one press, or a second press on the same request: still one line, the later one.
  const again = queueWith(first, { id: ID, accept: true }, now + 5);
  assert.deepEqual(again, [{ id: ID, accept: true, at: now + 5 }]);
  assert.equal(queueWith(again, { id: OTHER, accept: false }, now + 9).length, 2);
  assert.deepEqual(cleanQueue([...again, { id: OTHER, accept: true, at: now - KEEP_MS - 1 }, { id: 'x', accept: true, at: now }, { id: OTHER, accept: 'yes', at: now }, null, 'line'], now + 10), again);
  for (const stored of [null, undefined, {}, 'text', 3]) assert.deepEqual(cleanQueue(stored, now), []);
});

test('M365-3 a failed answer is dropped only when the server will never take it', () => {
  // Kept for the next try: no connection, a session to renew, a number to prove, an old build, a busy or failing server.
  for (const status of [0, 401, 403, 408, 426, 429, 500, 502, 503]) assert.equal(failureOutcome(status), 'later', String(status));
  // Dropped: not his request (or another account on this phone), a refused shape.
  for (const status of [400, 404, 409, 410, 422]) assert.equal(failureOutcome(status), 'gone', String(status));
});

test('M365-3 the app and the server name the same category, and the entry file defines the background task', () => {
  const server = readFileSync(new URL('../../server/src/directory/service.ts', import.meta.url), 'utf8');
  assert.ok(server.includes(`export const CONTACT_REQUEST_CATEGORY = '${CONTACT_CATEGORY}';`));
  // Android's closed-app task exists only if the ENTRY file installs it (no screen is evaluated in that context).
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).main, 'index.ts');
  const entry = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
  assert.ok(entry.includes("import 'expo-router/entry';") && entry.includes('installContactActions();'));
  // Every native module is looked up by name before its package is required (an OTA bundle on an older binary).
  const device = readFileSync(new URL('../src/lib/contactActions.ts', import.meta.url), 'utf8');
  for (const name of ['ExpoTaskManager', 'ExpoBackgroundNotificationTasksModule', 'ExpoNotificationCategoriesModule', 'ExpoNotificationsEmitter']) assert.ok(device.includes(`requireOptionalNativeModule('${name}')`), name);
  assert.ok(!/^import .* from 'expo-(task-manager|notifications)'/m.test(device));
});
