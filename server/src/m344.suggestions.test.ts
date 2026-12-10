import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildApp } from './app.js';
import type { Me } from './auth/service.js';
import { tipFor } from './companion/tips.js';
import { loadConfig } from './config.js';
import { DIRECTORY_SUGGESTIONS, DirectoryService, suggestionWeek, type PublicCard, type RegistryMember } from './directory/service.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { DAY_MS } from './riyadh.js';
import { MemoryKV } from './store.js';

// M344 «أعضاء يستحقون التعارف»: a few cards of the members directory offered to a member for the week, each opening
// the existing «طلب تواصل». Privacy first (owner, 2026-12-08): only what the directory already shows — never himself,
// never a hidden card, never a member he already asked or who asked him — and nothing of anybody's activity.
const me = (id: number, name: string, persona: string, kind: 'annual' | 'honorary' | 'partner' = 'annual', status = 'active'): Me =>
  ({ id, name, persona, jobTitle: 'مدير', phone: `+9665500000${id}`, email: `m${id}@example.com`, cardNumber: `I${id}`, membership: { status, kind, daysLeft: kind === 'honorary' ? null : 200, endDate: null } }) as unknown as Me;
const row = (contactId: number, name: string, persona: string, extra: Partial<RegistryMember> = {}): RegistryMember => ({ contactId, name, persona, jobTitle: 'مدير شركة', honorary: false, member: true, staff: false, realName: true, paid: true, country: 'sa', since: `2026-11-${String(10 + (contactId % 18)).padStart(2, '0')}T00:00:00Z`, ...extra });

const INVESTORS = [1, 2, 3, 4, 5, 6].map((id) => row(id, `مستثمر رقم ${id}`, 'investor'));
const FOUNDERS = [11, 12, 13, 14, 15, 16].map((id) => row(id, `رائد رقم ${id}`, 'entrepreneur'));
const viewer = me(100, 'سلمان الدوسري', 'investor');

function setup(rows: RegistryMember[] = [...INVESTORS, ...FOUNDERS, row(100, 'سلمان الدوسري', 'investor')]) {
  const kv = new MemoryKV();
  const service = new DirectoryService({ kv, publicUrl: 'https://x', registry: async () => rows });
  return { kv, service };
}
/** A Sunday noon in Riyadh, `weeks` weeks after 2026-12-13. */
const week = (weeks: number, dayOfWeek = 0) => Date.parse('2026-12-13T12:00:00+03:00') + (weeks * 7 + dayOfWeek) * DAY_MS;
const names = (cards: PublicCard[]) => cards.map((card) => card.name);

test('m344: the Riyadh week turns on Sunday', () => {
  assert.equal(suggestionWeek(Date.parse('2026-12-12T23:59:00+03:00')), '2026-12-06');
  assert.equal(suggestionWeek(Date.parse('2026-12-13T00:00:00+03:00')), '2026-12-13');
  assert.equal(suggestionWeek(Date.parse('2026-12-19T23:59:00+03:00')), '2026-12-13');
  assert.equal(suggestionWeek(Date.parse('2026-12-20T00:01:00+03:00')), '2026-12-20');
});

test('m344: a few directory cards for the week — the same all week, others later, never the reader, name and category only', async () => {
  const { service } = setup();
  // One member filled his own card: its line and interests still do not ride on a suggestion (M308).
  await service.join(me(11, 'رائد رقم 11', 'entrepreneur'), { headline: 'أبحث عن شريك في التقنية المالية', interests: ['fintech'], share: { email: true } });
  const listed = new Set(names(await service.browse(viewer, {}, 'ar')));

  const first = await service.suggestions(viewer, 'ar', week(0));
  assert.equal(first.week, '2026-12-13');
  assert.equal(first.members.length, DIRECTORY_SUGGESTIONS);
  assert.equal(new Set(first.members.map((card) => card.id)).size, DIRECTORY_SUGGESTIONS);
  // The same cards on every day of the week.
  for (const dayOfWeek of [1, 3, 6]) assert.deepEqual((await service.suggestions(viewer, 'ar', week(0, dayOfWeek))).members, first.members);

  const everSeen = new Set<string>();
  let founders = 0;
  let investors = 0;
  for (let index = 0; index < 40; index += 1) {
    const { members } = await service.suggestions(viewer, 'ar', week(index));
    for (const card of members) {
      everSeen.add(card.name);
      assert.ok(listed.has(card.name), 'only cards the directory lists');
      assert.notEqual(card.name, viewer.name, 'never himself');
      // What a directory tile shows, and not a field more: no job, no line, no interest, nothing about activity.
      assert.deepEqual(Object.keys(card).sort(), ['country', 'flag', 'headline', 'id', 'interests', 'jobTitle', 'name', 'persona', 'personaLabel', 'photo', 'vip']);
      assert.deepEqual([card.jobTitle, card.headline, card.interests], ['', '', []]);
      if (card.persona === 'entrepreneur') founders += 1;
      else investors += 1;
    }
  }
  assert.ok(everSeen.size > DIRECTORY_SUGGESTIONS, 'the weeks do not repeat one list');
  // An investor is offered entrepreneurs first — the category the card itself shows.
  assert.ok(founders > investors * 1.5, `entrepreneurs ${founders} vs investors ${investors}`);
  // A card opens its page, where «طلب تواصل» is.
  const page = await service.cardById(viewer, first.members[0]!.id, 'ar');
  assert.deepEqual([page?.relation, page?.canAsk], ['none', true]);
  // Two readers of the same week are not handed the same list.
  const another = await service.suggestions(me(1, 'مستثمر رقم 1', 'investor'), 'ar', week(0));
  assert.ok(!names(another.members).includes('مستثمر رقم 1'));
});

test('m344: never a hidden card, a card switched off, a member he asked, or a member whose request reached him', async () => {
  const { service } = setup();
  const everyWeek = async (who: Me) => {
    const seen = new Set<string>();
    for (let index = 0; index < 60; index += 1) for (const card of (await service.suggestions(who, 'ar', week(index))).members) seen.add(card.name);
    return seen;
  };
  assert.equal((await everyWeek(viewer)).size, 12, 'before anything: every listed member comes up over the weeks');

  // The team hid one; one switched himself off.
  await service.setHidden(12, true, 'الإدارة');
  await service.setVisible(me(13, 'رائد رقم 13', 'entrepreneur'), false);
  // He asked one (the request still waits at the team).
  const cards = await service.browse(viewer, {}, 'ar');
  const idOf = (name: string) => cards.find((card) => card.name === name)!.id;
  await service.ask(viewer, { to: idOf('رائد رقم 14'), note: '', share: { email: false } });
  // One asked HIM and the team let it through; another asked him and the team has not decided yet.
  const asker = me(15, 'رائد رقم 15', 'entrepreneur');
  const quiet = me(16, 'رائد رقم 16', 'entrepreneur');
  const viewerCard = (await service.browse(asker, {}, 'ar')).find((card) => card.name === viewer.name)!.id;
  await service.ask(asker, { to: viewerCard, note: '', share: { email: false } });
  await service.ask(quiet, { to: viewerCard, note: '', share: { email: false } });
  const reachedHim = (await service.adminList()).requests.find((request) => request.fromId === 15)!;
  assert.equal(await service.review(reachedHim.id, true, 'الإدارة'), true);

  const seen = await everyWeek(viewer);
  for (const gone of ['رائد رقم 12', 'رائد رقم 13', 'رائد رقم 14', 'رائد رقم 15']) assert.ok(!seen.has(gone), `${gone} must not be offered`);
  // A request the team has not let through is unknown to him: that member is offered like anyone (M308).
  assert.ok(seen.has('رائد رقم 16'));
  assert.ok(seen.has('رائد رقم 11'));
  // He declines the one that reached him: still never offered.
  assert.equal(await service.decide(viewer, reachedHim.id, false), true);
  assert.ok(!(await everyWeek(viewer)).has('رائد رقم 15'));

  // A directory of nobody else answers an empty list, not an error.
  const alone = setup([row(100, 'سلمان الدوسري', 'investor')]);
  assert.deepEqual((await alone.service.suggestions(viewer, 'ar', week(0))).members, []);
});

test('m344: the route keeps the directory door — a guest and a non-member get the locked answer with no member', async () => {
  const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
  const hub = new MockHubClient();
  const { app } = await buildApp({ config, kv: new MemoryKV(), hub });
  try {
    let serial = 0;
    const signUp = async (name: string, paid: boolean): Promise<string> => {
      serial += 1;
      const registered = await app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress: `10.45.0.${serial}`, payload: { name, country: 'sa', phone: `05583442${String(serial).padStart(2, '0')}`, email: `m344.s${serial}@gmail.com`, password: 'secret123', persona: 'investor', bio: 'حساب اختبار ترشيحات التعارف.' } });
      assert.equal(registered.statusCode, 200, registered.body);
      const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
      assert.equal(verified.statusCode, 200, verified.body);
      const { token, me: account } = verified.json() as { token: string; me: { id: number } };
      (hub as unknown as { contacts: Map<number, { role: string }> }).contacts.get(account.id)!.role = 'member';
      if (paid) await hub.call('activate_member', { contact_id: account.id, days: 365, reference: `GPA.344.${account.id}`, product: 'club_membership_annual', store: 'PLAY_STORE' });
      await app.inject({ method: 'GET', url: '/api/me?fresh=1', headers: { authorization: `Bearer ${token}` } });
      return token;
    };
    const read = (token?: string) => app.inject({ method: 'GET', url: '/api/directory/suggestions', headers: token ? { authorization: `Bearer ${token}` } : {} });

    const guest = await read();
    assert.equal(guest.statusCode, 200);
    assert.deepEqual(guest.json(), { locked: true, reason: 'guest', members: [] });
    assert.equal(guest.headers['cache-control'], 'no-store');

    const paid = await signUp('سالم القحطاني', true);
    const unpaid = await signUp('فهد الدوسري', false);
    await signUp('ناصر العلي', true);
    assert.deepEqual((await read(unpaid)).json(), { locked: true, reason: 'membership', members: [] });

    const mine = await read(paid);
    assert.equal(mine.statusCode, 200, mine.body);
    const answer = mine.json() as { locked: boolean; week: string; members: PublicCard[] };
    assert.equal(answer.locked, false);
    assert.match(answer.week, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(answer.members.length <= DIRECTORY_SUGGESTIONS);
    assert.ok(!answer.members.some((card) => card.name === 'سالم القحطاني'), 'never himself');
    assert.ok(!/phone|email|whatsapp|lastSeen|seenAt|joinedAt|contactId/i.test(mine.body), 'nothing but the public card');
  } finally {
    await app.close();
  }
});

test('m344: the advisor\'s tip that leads to the suggestions reaches members only, names nobody and keeps the copy rules', () => {
  const context = { project: null, sector: null, deal: null, percent: null };
  const keysOf = (member: boolean, lang: 'ar' | 'en') => {
    const tips = [];
    for (let day = 0; day < 60; day += 1) {
      const tip = tipFor({ persona: 'investor', member, name: lang === 'ar' ? 'سارة' : 'Sara', lang, seed: 3 }, day, context);
      if (tip) tips.push(tip);
    }
    return tips;
  };
  for (const lang of ['ar', 'en'] as const) {
    const tip = keysOf(true, lang).find((entry) => entry.key === 'directory');
    assert.ok(tip, `a member gets the tip (${lang})`);
    assert.equal(tip.route, '/directory');
    assert.ok(!/مجان/u.test(tip.title + tip.body));
    if (lang === 'en') assert.ok(!/[؀-ۿ]/.test(tip.title + tip.body), 'English only');
    assert.ok(!keysOf(false, lang).some((entry) => entry.key === 'directory'), 'never a non-member: the directory is locked for him');
  }
});
