import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isTestStoreEvent, storeEventNote } from './membership/storeLog.js';

test('M286: every store outcome gets a formal Arabic note, never the raw English reason', () => {
  const base = { type: 'INITIAL_PURCHASE', environment: 'PRODUCTION', reason: null };
  assert.equal(storeEventNote({ ...base, activation: 'activated' }), null);
  const notes = [
    storeEventNote({ ...base, activation: 'duplicate', reason: 'already activated by ev-1' }),
    storeEventNote({ ...base, activation: 'skipped', reason: 'sandbox purchase in production' }),
    storeEventNote({ ...base, activation: 'pending', reason: 'unknown app user id' }),
    storeEventNote({ ...base, activation: 'pending', reason: 'hub_down: timeout' }),
    storeEventNote({ ...base, activation: 'pending', reason: 'not_found: الحساب غير موجود' }),
    ...['CANCELLATION', 'EXPIRATION', 'BILLING_ISSUE', 'TEST', 'SOMETHING_NEW'].map((type) => storeEventNote({ ...base, type, activation: 'ignored', reason: `event ${type} does not activate` })),
  ];
  for (const note of notes) {
    assert.ok(note && /[؀-ۿ]/.test(note), `Arabic note: ${note}`);
    assert.ok(!/[A-Za-z]/.test(note), `no English: ${note}`);
  }
  assert.equal(new Set(notes).size, notes.length, 'each case says something of its own');
});

test('M286: sandbox purchases and the store TEST ping are test traffic; production purchases are not', () => {
  assert.equal(isTestStoreEvent({ type: 'RENEWAL', environment: 'SANDBOX' }), true);
  assert.equal(isTestStoreEvent({ type: 'TEST', environment: 'PRODUCTION' }), true);
  assert.equal(isTestStoreEvent({ type: 'INITIAL_PURCHASE', environment: 'PRODUCTION' }), false);
  assert.equal(isTestStoreEvent({ type: 'SYNC', environment: 'PRODUCTION' }), false);
});
