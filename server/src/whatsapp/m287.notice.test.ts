import assert from 'node:assert/strict';
import { test } from 'node:test';

import { postInputSchema } from '../posts/service.js';
import { MemoryKV } from '../store.js';
import { WhatsappClient, type WaTemplate } from './client.js';
import { WhatsappService } from './service.js';
import { noticeTemplate, PREFERRED_TEMPLATES, TEMPLATE_NAMES } from './templates.js';

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Meta as the sender sees it: the plain notice (M307) approved in ar + en, the meetup notice in Arabic only; the old account notice is still listed. */
function build(extra: Record<string, Record<string, string>> = {}): { service: WhatsappService; sent: string[] } {
  const sent: string[] = [];
  // «STATUS:CATEGORY»; the plain notice is Marketing by the owner's choice (M307).
  const approved: Record<string, Record<string, string>> = { club_account_notice: { ar: 'APPROVED:UTILITY', en: 'APPROVED:UTILITY' }, club_notice_meetup: { ar: 'APPROVED:MARKETING', en: 'PENDING:MARKETING' }, club_inbox_notice: { ar: 'APPROVED:MARKETING', en: 'APPROVED:MARKETING' }, ...extra };
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    if (text.includes('/message_templates')) {
      const name = new URL(text).searchParams.get('name') ?? '';
      const data: WaTemplate[] = Object.entries(approved[name] ?? {}).map(([language, state]) => ({ name, language, status: state.split(':')[0] ?? '', category: state.split(':')[1] ?? '', components: [{ type: 'HEADER', format: 'TEXT', text: 'نادي المستثمرين' }, { type: 'BODY', text: 'مرحبًا {{1}}، رسالة.' }] }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    }
    sent.push((JSON.parse(String(init?.body ?? '{}')) as { template: { name: string } }).template.name);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.m287-${sent.length}` }] }), { status: 200 });
  }) as typeof fetch;
  const client = new WhatsappClient({ token: 'EAAB-test-token-not-real-0287', phoneId: '111', wabaId: '222', fetchImpl });
  return { service: new WhatsappService({ kv: new MemoryKV(), log: silentLog, client, enabled: true }), sent };
}

test('M287: a post asks for its typed notice; an event invites by itself', () => {
  assert.equal(noticeTemplate({ kind: 'post' }), 'club_inbox_notice');
  assert.equal(noticeTemplate({}), 'club_inbox_notice');
  assert.equal(noticeTemplate({ kind: 'event' }), 'club_notice_event');
  assert.equal(noticeTemplate({ kind: 'event', notice: 'meetup' }), 'club_notice_meetup');
  assert.equal(noticeTemplate({ kind: 'poll', notice: 'opportunity' }), 'club_notice_opportunity');
  assert.equal(postInputSchema.safeParse({ title: 'ملتقى', notice: 'meetup' }).success, true);
  assert.equal(postInputSchema.safeParse({ title: 'ملتقى', notice: 'promo' }).success, false);
});

test('M287: the chosen notice goes out where Meta approved it; elsewhere the plain notice carries the message', async () => {
  const { service, sent } = build();
  const ar = await service.sendNotice('admin_message', { phone: '0558328701', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:ar', template: 'club_notice_meetup' });
  const en = await service.sendNotice('admin_message', { phone: '0558328702', lang: 'en', name: 'Lana Carter', ref: 'm287:en', template: 'club_notice_meetup' });
  const missing = await service.sendNotice('admin_message', { phone: '0558328703', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:none', template: 'club_notice_update' });
  assert.deepEqual([ar.channel, en.channel, missing.channel], ['whatsapp', 'whatsapp', 'whatsapp']);
  assert.deepEqual(sent, ['club_notice_meetup', 'club_inbox_notice', 'club_inbox_notice']);
});

test('M307: the plain management message has ONE notice in both languages, Marketing or not, and the old account notice is never sent', async () => {
  const { service, sent } = build();
  await service.sendNotice('admin_message', { phone: '0558328704', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:msg-ar', template: noticeTemplate({}) });
  await service.sendNotice('admin_message', { phone: '0558328705', lang: 'en', name: 'Lana Carter', ref: 'm287:msg-en' });
  assert.deepEqual(sent, ['club_inbox_notice', 'club_inbox_notice']);
  assert.deepEqual(PREFERRED_TEMPLATES.admin_message, ['club_account_inbox', 'club_inbox_alert'], 'M334: tried first, absent here');
  assert.equal(TEMPLATE_NAMES.admin_message, 'club_inbox_notice');
});

test('M334: the plain notice goes out as the Utility account update where Meta approved it as Utility; a typed notice keeps its own; re-classed as Marketing it is passed over', async () => {
  const utility = build({ club_account_inbox: { ar: 'APPROVED:UTILITY', en: 'PENDING:UTILITY' } });
  await utility.service.sendNotice('admin_message', { phone: '0558328711', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334:ar', template: noticeTemplate({}) });
  await utility.service.sendNotice('admin_message', { phone: '0558328712', lang: 'en', name: 'Lana Carter', ref: 'm334:en', template: noticeTemplate({}) });
  await utility.service.sendNotice('admin_message', { phone: '0558328713', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334:meetup', template: 'club_notice_meetup' });
  await utility.service.sendNotice('admin_message', { phone: '0558328714', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334:none' });
  assert.deepEqual(utility.sent, ['club_account_inbox', 'club_inbox_notice', 'club_notice_meetup', 'club_account_inbox']);

  const reclassed = build({ club_account_inbox: { ar: 'APPROVED:MARKETING', en: 'APPROVED:MARKETING' } });
  await reclassed.service.sendNotice('admin_message', { phone: '0558328715', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334:re', template: noticeTemplate({}) });
  assert.deepEqual(reclassed.sent, ['club_inbox_notice']);
});

test('M334b: Arabic takes the second account alert when Meta re-classed the first as Marketing; English keeps the first', async () => {
  const mixed = build({ club_account_inbox: { ar: 'APPROVED:MARKETING', en: 'APPROVED:UTILITY' }, club_inbox_alert: { ar: 'APPROVED:UTILITY' } });
  await mixed.service.sendNotice('admin_message', { phone: '0558328721', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334b:ar', template: noticeTemplate({}) });
  await mixed.service.sendNotice('admin_message', { phone: '0558328722', lang: 'en', name: 'Lana Carter', ref: 'm334b:en', template: noticeTemplate({}) });
  assert.deepEqual(mixed.sent, ['club_inbox_alert', 'club_account_inbox']);

  const both = build({ club_account_inbox: { ar: 'APPROVED:MARKETING' }, club_inbox_alert: { ar: 'APPROVED:MARKETING' } });
  await both.service.sendNotice('admin_message', { phone: '0558328723', lang: 'ar', name: 'سلطان العتيبي', ref: 'm334b:both', template: noticeTemplate({}) });
  assert.deepEqual(both.sent, ['club_inbox_notice'], 'both Marketing: the plain notice as before');
});
