// M366 «أضف صورتك الشخصية»: when the photo popup may open. Run inside app/: node --test scripts/m366-picture-offer.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

const { markCardSeen, markShown, offerDue, offerMayOpen, OFFER_GAP_DAYS, OFFER_MAX_SHOWS, parseMark, pictureSettleMs, PICTURE_LAUNCH_SETTLE_MS, PICTURE_SETTLE_MS } = await import('../src/lib/pictureOfferRules.ts');

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse('2026-12-20T10:00:00Z');

test('M366 the popup comes at most three times, fourteen days apart', () => {
  let mark = parseMark(null);
  assert.equal(offerDue(mark, NOW), true);
  mark = markShown(mark, NOW);
  assert.equal(offerDue(mark, NOW + (OFFER_GAP_DAYS - 1) * DAY), false);
  assert.equal(offerDue(mark, NOW + OFFER_GAP_DAYS * DAY), true);
  for (let i = 1; i < OFFER_MAX_SHOWS; i += 1) mark = markShown(mark, NOW + i * OFFER_GAP_DAYS * DAY);
  assert.equal(mark.shows, OFFER_MAX_SHOWS);
  assert.equal(offerDue(mark, NOW + 1000 * DAY), false, 'after the third time, never again');
});

test('M366 a new account\'s home card holds the popup back for two weeks after its last day', () => {
  const mark = markCardSeen(parseMark(null), NOW);
  assert.equal(mark.shows, 0);
  assert.equal(offerDue(mark, NOW + 13 * DAY), false);
  assert.equal(offerDue(mark, NOW + 14 * DAY), true);
});

test('M366 a damaged mark reads as none', () => {
  assert.deepEqual(parseMark('{not json'), { shows: 0, at: 0 });
  assert.deepEqual(parseMark('{"shows":-2,"at":"x"}'), { shows: 0, at: 0 });
  assert.deepEqual(parseMark(JSON.stringify({ shows: 2, at: NOW })), { shows: 2, at: NOW });
});

test('M366 never over a popup, a film, a number step, off the tabs, or for a member who wears his own photo', () => {
  const ready = { accountId: 5, hasPhoto: false, onTabs: true, calm: true, free: true, filmPlaying: false, anyChoice: true };
  assert.equal(offerMayOpen(ready), true);
  for (const change of [{ accountId: 0 }, { hasPhoto: true }, { hasPhoto: null }, { onTabs: false }, { calm: false }, { free: false }, { filmPlaying: true }, { anyChoice: false }]) {
    assert.equal(offerMayOpen({ ...ready, ...change }), false, JSON.stringify(change));
  }
});

test('M366 the face sign-in offer of a fresh sign-in comes first', () => {
  assert.equal(pictureSettleMs(true), PICTURE_SETTLE_MS);
  assert.equal(pictureSettleMs(false), PICTURE_LAUNCH_SETTLE_MS);
  assert.ok(PICTURE_SETTLE_MS > 2_500 && PICTURE_LAUNCH_SETTLE_MS > 12_000);
});
