import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Me } from './auth/service.js';
import { BACKUP_ADMIN_UUID_KEY } from './backup/service.js';
import { memberRegistry, registryMember } from './directory/registry.js';
import { DIRECTORY_KEY, DirectoryService, type RegistryMember } from './directory/service.js';
import type { HubAccount, HubBody, HubClient, HubOp } from './hub/types.js';
import { MemoryKV } from './store.js';

// M314 (owner, 2026-12-01: «دليل الأعضاء فاضي تماما انا كنت عايز كل الأعضاء اوتوماتيك تظهر وبس اللي يختار انه يختفي هو
// اللي ما يظهر لكن العادي ان كله يظهر»): every active member is listed by default, with his name and category; only
// his own switch (or the team) takes him out. The honorary members stay apart. Nothing of the registry is stored.
const me = (id: number, name: string, persona: string, kind: 'annual' | 'honorary' | 'partner' = 'annual', status = 'active'): Me =>
  ({ id, name, persona, jobTitle: 'مدير', phone: `+9665500000${id}`, email: `m${id}@example.com`, cardNumber: `I${id}`, membership: { status, kind, daysLeft: kind === 'honorary' ? null : 200, endDate: null } }) as unknown as Me;
const row = (contactId: number, name: string, persona: string, extra: Partial<RegistryMember> = {}): RegistryMember => ({ contactId, name, persona, jobTitle: 'مدير شركة', honorary: false, member: true, staff: false, realName: true, paid: true, country: 'sa', since: `2026-11-${String(10 + contactId).padStart(2, '0')}T00:00:00Z`, ...extra });

function setup(rows: RegistryMember[] | null = [row(1, 'سلمان الدوسري', 'investor'), row(2, 'خالد الشمري', 'entrepreneur', { paid: false }), row(3, 'فهد المطيري', 'neutral'), row(4, 'عضو المجلس', 'investor', { honorary: true }), row(5, '', 'investor')]) {
  const kv = new MemoryKV();
  const state = { rows };
  const service = new DirectoryService({ kv, publicUrl: 'https://x', registry: async () => state.rows });
  return { kv, state, service };
}
const viewer = me(9, 'المشاهد', 'neutral');
const names = async (service: DirectoryService, filters: { q?: string; persona?: string } = {}) => (await service.browse(viewer, filters, 'ar')).map((card) => card.name);

test('m314: every active member is listed by default — name and category only, paid first, honorary and nameless apart', async () => {
  const { kv, service } = setup();
  const cards = await service.browse(viewer, {}, 'ar');
  // Paid first (1, 3), then the given membership (2); newest first within each part. The board member and the account with no name are not listed.
  assert.deepEqual(cards.map((card) => card.name), ['فهد المطيري', 'سلمان الدوسري', 'خالد الشمري']);
  assert.deepEqual(cards.map((card) => [card.personaLabel, card.jobTitle, card.headline, card.interests]), [['محايد', '', '', []], ['مستثمر', '', '', []], ['رائد أعمال', '', '', []]]);
  // A card id is a UUID that is not the contact id, and it is the same on every answer.
  for (const card of cards) assert.match(card.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual((await service.browse(viewer, {}, 'ar')).map((card) => card.id), cards.map((card) => card.id));
  // The category filter and the search work on them as on any card.
  assert.deepEqual(await names(service, { persona: 'investor' }), ['سلمان الدوسري']);
  assert.deepEqual(await names(service, { q: 'خالد' }), ['خالد الشمري']);
  // The card page opens; nothing of the registry was written — only the salt the ids are drawn from.
  assert.equal((await service.cardById(viewer, cards[1]!.id, 'ar'))?.card.name, 'سلمان الدوسري');
  const stored = (await kv.get<{ profiles: unknown[]; salt?: string }>(DIRECTORY_KEY))!;
  assert.deepEqual(stored.profiles, []);
  assert.match(stored.salt ?? '', /^[a-f0-9]{32}$/);
  assert.ok(!JSON.stringify(stored).includes('سلمان'));
});

test('m314: opening the directory gives the member his record under the same card id; the switch and «حذف بطاقتي» keep him out', async () => {
  const { service } = setup();
  const before = (await service.browse(viewer, {}, 'ar')).find((card) => card.name === 'سلمان الدوسري')!.id;
  const mine = await service.mine(me(1, 'سلمان الدوسري', 'investor'), 'ar');
  assert.deepEqual([mine.listed, mine.visible, mine.card?.id], [true, true, before]);
  assert.equal((await names(service)).filter((name) => name === 'سلمان الدوسري').length, 1);

  // His switch: off → out of every answer; on → back with the same card.
  assert.equal(await service.setVisible(me(1, 'سلمان الدوسري', 'investor'), false), true);
  assert.ok(!(await names(service)).includes('سلمان الدوسري'));
  assert.equal(await service.cardById(viewer, before, 'ar'), null);
  await service.setVisible(me(1, 'سلمان الدوسري', 'investor'), true);
  assert.ok((await names(service)).includes('سلمان الدوسري'));

  // A member who never opened the directory can switch off too: the switch writes his record, hidden.
  assert.equal(await service.setVisible(me(3, 'فهد المطيري', 'neutral'), false), true);
  assert.ok(!(await names(service)).includes('فهد المطيري'));

  // Deleting the card wipes its text and keeps him hidden: he does not come back by default.
  await service.join(me(2, 'خالد الشمري', 'entrepreneur'), { headline: 'أبحث عن شريك', interests: [], share: { email: true } });
  await service.leave(me(2, 'خالد الشمري', 'entrepreneur'));
  const left = await service.mine(me(2, 'خالد الشمري', 'entrepreneur'), 'ar');
  assert.deepEqual([left.listed, left.visible, left.profile], [true, false, { headline: '', interests: [], share: { email: false } }]);
  assert.ok(!(await names(service)).includes('خالد الشمري'));

  // An account listed nowhere (M314b: no membership and no real name) gets no record from either act.
  assert.equal(await service.setVisible(me(7, 'تجربة', 'neutral', 'annual', 'expired'), false), false);
  await service.leave(me(7, 'تجربة', 'neutral', 'annual', 'expired'));
  assert.equal((await service.mine(me(7, 'تجربة', 'neutral', 'annual', 'expired'), 'ar')).listed, false);
});

test('m314: an honorary member is listed only when he fills «بطاقتي» himself', async () => {
  const { service } = setup();
  const board = me(4, 'عضو المجلس', 'investor', 'honorary');
  assert.equal((await service.mine(board, 'ar')).listed, false);
  assert.ok(!(await names(service)).includes('عضو المجلس'));
  await service.join(board, { headline: 'عضو مجلس الإدارة', interests: [], share: { email: false } });
  assert.ok((await names(service)).includes('عضو المجلس'));
});

test('m314: a request to a member listed by default passes the team and reaches him; the team can hide him', async () => {
  const { service } = setup();
  const asker = me(1, 'سلمان الدوسري', 'investor');
  const target = (await service.browse(asker, {}, 'ar')).find((card) => card.name === 'فهد المطيري')!;
  await service.ask(asker, { to: target.id, note: '', share: { email: false } });
  const listed = await service.adminList();
  const request = listed.requests[0]!;
  assert.deepEqual([request.toId, request.toName, request.review], [3, 'فهد المطيري', 'waiting']);
  // The dashboard lists the members listed by default, marked as such.
  assert.deepEqual(listed.members.filter((entry) => entry.auto).map((entry) => entry.name).sort(), ['خالد الشمري', 'سلمان الدوسري', 'فهد المطيري'].sort());
  assert.equal(await service.review(request.id, true, 'الإدارة'), true);
  assert.equal((await service.requestsOf(me(3, 'فهد المطيري', 'neutral'), 'ar')).incoming.length, 1);

  // The team hides a member who has no record; he leaves every answer, and showing him again brings him back.
  assert.equal(await service.setHidden(2, true, 'الإدارة'), true);
  assert.ok(!(await names(service)).includes('خالد الشمري'));
  assert.equal(await service.setHidden(2, false, 'الإدارة'), true);
  assert.ok((await names(service)).includes('خالد الشمري'));
  assert.equal(await service.setHidden(999, true, 'الإدارة'), false);
});

test('m314: the registry is fresher than a stored record; unknown registry = the saved cards only; a deleted account leaves at once', async () => {
  const { service, state } = setup();
  // His record says the membership ended (copied at his last visit); the hub says he renewed: he is shown.
  await service.join(me(1, 'سلمان الدوسري', 'investor'), { headline: 'سطر', interests: [], share: { email: false } }, Date.now() - 400 * 24 * 3600_000);
  assert.ok((await names(service)).includes('سلمان الدوسري'));
  // The hub cannot answer: only the saved cards, by their own dates (his has ended).
  state.rows = null;
  assert.deepEqual(await names(service), []);
  state.rows = [row(1, 'سلمان الدوسري', 'investor'), row(3, 'فهد المطيري', 'neutral')];
  // The account is deleted: gone with that act, although the cached registry still names him.
  await service.forgetContact(3);
  assert.deepEqual(await names(service), ['سلمان الدوسري']);
});

test('m314b: every registered account is listed — without a membership too — except a fake name, the team and the board', async () => {
  const { service } = setup([
    row(1, 'سلمان الدوسري', 'investor'),
    row(2, 'Fahad', 'neutral', { realName: false }),
    row(3, 'نورة القحطاني', 'entrepreneur', { member: false, paid: false }),
    row(4, 'تجربة تست', 'neutral', { member: false, paid: false, realName: false }),
    row(5, 'مدير المحتوى', 'neutral', { member: false, paid: false, staff: true }),
    row(6, 'عضو المجلس', 'investor', { honorary: true, paid: false }),
    row(7, 'ريم الشهري', 'investor', { member: false, paid: false }),
  ]);
  // Paid first, newest first in each part; a member keeps the M314 rule (any name); without a membership the name
  // must read as a real one.
  assert.deepEqual(await names(service), ['Fahad', 'سلمان الدوسري', 'ريم الشهري', 'نورة القحطاني']);
  assert.deepEqual(await names(service, { persona: 'investor' }), ['سلمان الدوسري', 'ريم الشهري']);
  // An account without a membership listed by default holds his own switch; the board member has none to hold.
  const noura = me(3, 'نورة القحطاني', 'entrepreneur', 'annual', 'unactivated');
  assert.equal(await service.setVisible(noura, false), true);
  assert.ok(!(await names(service)).includes('نورة القحطاني'));
  assert.equal(await service.setVisible(noura, true), true);
  assert.ok((await names(service)).includes('نورة القحطاني'));
  assert.equal((await service.mine(noura, 'ar')).listed, true);
  assert.equal(await service.setVisible(me(6, 'عضو المجلس', 'investor', 'honorary'), false), false);
  assert.equal(await service.setVisible(me(8, 'تجربة تست', 'neutral', 'annual', 'unactivated'), false), false);
  // Opening the directory stays the members' door (the route answers the locked page; the service says so).
  assert.equal(service.canBrowse(noura), false);
});

test('m314: the registry reader — registered accounts only, every page once, cached, and null without a remembered admin', async () => {
  const account = (id: number, state: string, extra: Partial<HubAccount> = {}) => ({ id, name: ` عضو رقم${id === 1 ? '' : id} `, persona: 'investor', job_title: 'مدير', state, role: 'member', created_at: '2026-11-01 09:30:00', honorary: 0, partner: 0, ...extra }) as unknown as HubAccount;
  assert.deepEqual(registryMember(account(1, 'member')), { contactId: 1, name: 'عضو رقم', persona: 'investor', jobTitle: 'مدير', honorary: false, member: true, staff: false, realName: true, paid: true, country: '', since: '2026-11-01T09:30:00.000Z' });
  // M314b: an account without a membership running is registered too; a sign-up still waiting for its code and a lead are not.
  assert.deepEqual([registryMember(account(1, 'unpaid'))?.member, registryMember(account(1, 'unpaid'))?.paid, registryMember(account(1, 'expired'))?.member], [false, false, false]);
  assert.deepEqual([registryMember(account(2, 'pending')), registryMember(account(2, 'lead'))], [null, null]);
  assert.deepEqual([registryMember(account(3, 'member', { honorary: 1 }))?.honorary, registryMember(account(3, 'member', { honorary: 1 }))?.paid, registryMember(account(4, 'member', { partner: 1 }))?.paid], [true, false, false]);
  assert.deepEqual([registryMember(account(5, 'unpaid', { role: 'admin' }))?.staff, registryMember(account(5, 'member', { role: 'admin' }))?.staff, registryMember(account(6, 'unpaid', { name: 'test' }))?.realName], [true, false, false]);

  const all = [...Array.from({ length: 150 }, (_, index) => account(index + 1, index % 2 ? 'member' : 'unpaid')), account(151, 'pending')];
  // The hub pages by offset over a list ordered by activity: an account can appear on two pages.
  all.splice(100, 0, account(1, 'unpaid'));
  const calls: HubBody[] = [];
  let failing = false;
  const hub: HubClient = {
    mode: 'mock',
    call: async (op: HubOp, body: HubBody) => {
      assert.equal(op, 'admin_accounts');
      if (failing) throw new Error('hub down');
      calls.push(body);
      const page = Number(body.page);
      return { ok: true, items: all.slice((page - 1) * 100, page * 100), total: all.length, page, per_page: 100, counts: {} } as never;
    },
  };
  const kv = new MemoryKV();
  let clock = 1_000_000;
  const read = memberRegistry({ hub, kv, now: () => clock });
  assert.equal(await read(), null);
  await kv.set(BACKUP_ADMIN_UUID_KEY, { uuid: 'admin-uuid' });
  assert.equal((await read())?.length, 150);
  assert.deepEqual(calls.map((body) => [body.uuid, body.state, body.page]), [['admin-uuid', 'all', 1], ['admin-uuid', 'all', 2]]);
  // Cached for five minutes; a hub hiccup after that keeps the last list for an hour, then nothing.
  clock += 60_000;
  await read();
  assert.equal(calls.length, 2);
  failing = true;
  clock += 10 * 60_000;
  assert.equal((await read())?.length, 150);
  clock += 2 * 60 * 60_000;
  assert.equal(await read(), null);
});

test('m314c + m332: only the annual (or honorary) membership opens the directory and asks; whoever is shown is asked and answers', async () => {
  const { service, state } = setup([
    row(1, 'سلمان الدوسري', 'investor'),
    row(2, 'نورة القحطاني', 'entrepreneur', { member: false, paid: false }),
    row(3, 'فهد المطيري', 'neutral'),
    row(4, 'شريك النجاح', 'investor', { paid: false }),
  ]);
  const salman = me(1, 'سلمان الدوسري', 'investor');
  const partner = me(4, 'شريك النجاح', 'investor', 'partner');
  // The door: annual and honorary in; Success Partners, an ended membership and none at all read the lock.
  assert.deepEqual([salman, me(5, 'عضو المجلس', 'investor', 'honorary'), partner, me(6, 'عضو سابق', 'neutral', 'annual', 'expired'), me(2, 'نورة القحطاني', 'entrepreneur', 'annual', 'unactivated')].map((who) => service.canBrowse(who)), [true, true, false, false, false]);

  // M332: «طلب تواصل» is offered toward every card that is shown — a paid member, an account without a membership, a partner.
  const cards = await service.browse(salman, {}, 'ar');
  const idOf = (name: string) => cards.find((card) => card.name === name)!.id;
  assert.deepEqual([(await service.cardById(salman, idOf('فهد المطيري'), 'ar'))?.canAsk, (await service.cardById(salman, idOf('نورة القحطاني'), 'ar'))?.canAsk, (await service.cardById(salman, idOf('شريك النجاح'), 'ar'))?.canAsk], [true, true, true]);
  // Sending stays the annual member's right: a request FROM an account without the annual membership is refused.
  await assert.rejects(service.ask(partner, { to: idOf('فهد المطيري'), note: '', share: { email: false } }), (error: { code?: string }) => error.code === 'membership_required');
  // An honorary member who filled his card is asked like anyone.
  await service.join(me(5, 'عضو المجلس', 'investor', 'honorary'), { headline: 'عضو مجلس الإدارة', interests: [], share: { email: false } });
  const board = (await service.browse(salman, {}, 'ar')).find((card) => card.name === 'عضو المجلس')!;
  assert.equal((await service.cardById(salman, board.id, 'ar'))?.canAsk, true);

  // The annual member asks an account WITHOUT a membership. The team's gate is where it was: nothing reaches her before it.
  const noura = me(2, 'نورة القحطاني', 'entrepreneur', 'annual', 'unactivated');
  await service.ask(salman, { to: idOf('نورة القحطاني'), note: 'أود التعارف', share: { email: false } });
  const waiting = (await service.adminList()).requests[0]!;
  assert.equal((await service.mine(noura, 'ar')).incoming, 0);
  assert.deepEqual((await service.requestsOf(noura, 'ar')).incoming, []);
  assert.equal(await service.review(waiting.id, true, 'الإدارة'), true);
  // Approved: she counts it and reads it, and the card of whoever asked her — no other card, and the directory stays locked.
  assert.equal(service.canBrowse(noura), false);
  assert.equal((await service.mine(noura, 'ar')).incoming, 1);
  const hers = await service.requestsOf(noura, 'ar');
  assert.deepEqual([hers.incoming.length, hers.incoming[0]?.state, hers.incoming[0]?.member.name, hers.incoming[0]?.contact, hers.outgoing.length], [1, 'pending', 'سلمان الدوسري', null, 0]);
  const salmanCard = (await service.browse(me(3, 'فهد المطيري', 'neutral'), {}, 'ar')).find((card) => card.name === 'سلمان الدوسري')!.id;
  assert.equal((await service.cardOfRequester(noura, salmanCard, 'ar'))?.relation, 'incoming');
  assert.equal(await service.cardOfRequester(noura, idOf('فهد المطيري'), 'ar'), null);
  // She still cannot send, and she accepts without a membership: both sides read the introduction.
  await assert.rejects(service.ask(noura, { to: idOf('فهد المطيري'), note: '', share: { email: false } }), (error: { code?: string }) => error.code === 'membership_required');
  assert.equal(await service.decide(noura, waiting.id, true), true);
  assert.equal((await service.requestsOf(noura, 'ar')).incoming[0]?.state, 'accepted');
  assert.equal((await service.requestsOf(salman, 'ar')).outgoing[0]?.state, 'accepted');
  assert.equal((await service.cardById(salman, idOf('نورة القحطاني'), 'ar'))?.relation, 'accepted');

  // A member whose membership ended while a request waited is still reached, and he answers; what he SENT while he had it stays locked.
  const fahd = me(3, 'فهد المطيري', 'neutral');
  await service.ask(fahd, { to: salmanCard, note: '', share: { email: false } });
  await service.ask(salman, { to: board.id, note: '', share: { email: false } });
  await service.ask(me(5, 'عضو المجلس', 'investor', 'honorary'), { to: idOf('فهد المطيري'), note: '', share: { email: false } });
  const toFahd = (await service.adminList()).requests.find((entry) => entry.toName === 'فهد المطيري')!;
  state.rows = state.rows!.map((entry) => (entry.contactId === 3 ? { ...entry, member: false, paid: false } : entry));
  assert.equal(await service.review(toFahd.id, true, 'الإدارة'), true);
  const lapsed = me(3, 'فهد المطيري', 'neutral', 'annual', 'expired');
  const his = await service.requestsOf(lapsed, 'ar');
  assert.deepEqual([(await service.mine(lapsed, 'ar')).incoming, his.incoming.length, his.outgoing.length], [1, 1, 0]);
  assert.equal(await service.decide(lapsed, toFahd.id, true), true);
});
