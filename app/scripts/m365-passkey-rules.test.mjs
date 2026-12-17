// M365-2 «الدخول ببصمة الوجه»: who sees the gate's button, who is offered it. Run inside app/: node --test scripts/m365-passkey-rules.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { gateButtonShown, markAfterRemoval, markAfterSignIn, offerAfterSession, offerMayOpen, offerSettleMs, OFFER_LAUNCH_SETTLE_MS, OFFER_SETTLE_MS } = await import('../src/lib/passkeyRules.ts');

test('M365-2 the gate draws the face button only on a phone where the face sign-in is known to be on', () => {
  assert.equal(gateButtonShown({ usable: true, marked: true }), true);
  // Everyone else sees the gate as it was: no mark, no button — whatever the server offers.
  assert.equal(gateButtonShown({ usable: true, marked: false }), false);
  // The switch off, or a binary before 2.0.0: nothing, even on a phone that was marked.
  assert.equal(gateButtonShown({ usable: false, marked: true }), false);
  assert.equal(gateButtonShown({ usable: false, marked: false }), false);
});

test('M365-2 the mark follows what the phone really holds', () => {
  // A passkey that signed in sets it — also from the gate's quiet look on a phone that got it with the cloud account.
  assert.equal(markAfterSignIn('ok', false), true);
  // A try that found no passkey, or one the club no longer accepts, takes the button away.
  assert.equal(markAfterSignIn('none', true), false);
  assert.equal(markAfterSignIn('unknown', true), false);
  // A closed sheet, a dropped connection or the switch going off say nothing either way.
  for (const outcome of ['cancelled', 'failed', 'unavailable', 'exists']) {
    assert.equal(markAfterSignIn(outcome, true), true, outcome);
    assert.equal(markAfterSignIn(outcome, false), false, outcome);
  }
  // «إيقاف» / removing this phone's passkey clears it; removing another device's keeps it.
  assert.equal(markAfterRemoval({ marked: true, hadOneHere: true, goneHere: true, left: 1 }), false);
  assert.equal(markAfterRemoval({ marked: true, hadOneHere: true, goneHere: false, left: 1 }), true);
  assert.equal(markAfterRemoval({ marked: true, hadOneHere: false, goneHere: true, left: 2 }), true);
  assert.equal(markAfterRemoval({ marked: true, hadOneHere: false, goneHere: false, left: 0 }), false);
});

test('M365-2 the offer reaches every signed-in member once — fresh sign-in and a session already there alike', () => {
  // A sign-in without a passkey, and a member who was already signed in when he updated: both wait for the offer.
  assert.equal(offerAfterSession({ byPasskey: false, current: '' }), 'pending');
  assert.equal(offerAfterSession({ byPasskey: false, current: 'pending' }), 'pending');
  // Shown once (whatever he answered): never again on this phone.
  assert.equal(offerAfterSession({ byPasskey: false, current: 'done' }), 'done');
  // A session that began with the face is never offered what it has.
  assert.equal(offerAfterSession({ byPasskey: true, current: '' }), 'done');
  assert.equal(offerAfterSession({ byPasskey: true, current: 'pending' }), 'done');
});

test('M365-2 the offer opens only on a free screen, for a proven member without a passkey on this phone', () => {
  const ok = { usable: true, accountId: 7, onTabs: true, calm: true, free: true, filmPlaying: false, state: 'pending', hasPasskeyHere: false };
  assert.equal(offerMayOpen(ok), true);
  const no = (over, why) => assert.equal(offerMayOpen({ ...ok, ...over }), false, why);
  no({ usable: false }, 'the switch is off or the binary is older than 2.0.0');
  no({ accountId: 0 }, 'a guest');
  no({ onTabs: false }, 'not on the tabs');
  no({ calm: false }, 'the number is not proven yet');
  no({ free: false }, 'another popup is open');
  no({ filmPlaying: true }, 'a film is playing in place');
  no({ state: 'done' }, 'already shown once');
  no({ state: '' }, 'not marked');
  no({ hasPasskeyHere: true }, 'this phone already holds the passkey');
});

test('M365-2 a member who opens the app already signed in meets his home and film first', () => {
  assert.equal(offerSettleMs(true), OFFER_SETTLE_MS);
  assert.equal(offerSettleMs(false), OFFER_LAUNCH_SETTLE_MS);
  assert.ok(OFFER_LAUNCH_SETTLE_MS >= 10_000, 'the film has the screen to itself first');
});

test('M365-2 the screens use these rules (not a copy of them)', () => {
  const gate = readFileSync(new URL('../src/components/PasskeyEntry.tsx', import.meta.url), 'utf8');
  assert.match(gate, /if \(!gateButtonShown\(\{ usable, marked \}\)\) return null;/);
  // The quiet look does not depend on the mark: a synced passkey on a new phone still gets in.
  assert.match(gate, /if \(!usable \|\| !free \|\| !quietLookSupported\(\)\) return;/);
  const offer = readFileSync(new URL('../src/components/PasskeyOffer.tsx', import.meta.url), 'utf8');
  assert.match(offer, /offerAfterSession\(/);
  assert.match(offer, /offerMayOpen\(/);
  assert.match(offer, /offerSettleMs\(fromGate\.current\)/);
});
