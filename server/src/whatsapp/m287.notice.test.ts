import assert from 'node:assert/strict';
import { test } from 'node:test';

import { postInputSchema } from '../posts/service.js';
import { MemoryKV } from '../store.js';
import { WhatsappClient, type WaTemplate } from './client.js';
import { WhatsappService } from './service.js';
import { noticeTemplate } from './templates.js';

const silentLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** Meta as the sender sees it: club_account_notice approved in ar + en, the meetup notice approved in Arabic only. */
function build(): { service: WhatsappService; sent: string[] } {
  const sent: string[] = [];
  // «STATUS:CATEGORY»; the plain message is Utility in Arabic and was re-classed as Marketing in English.
  const approved: Record<string, Record<string, string>> = { club_account_notice: { ar: 'APPROVED:UTILITY', en: 'APPROVED:UTILITY' }, club_notice_meetup: { ar: 'APPROVED:MARKETING', en: 'PENDING:MARKETING' }, club_notice_message: { ar: 'APPROVED:UTILITY', en: 'APPROVED:MARKETING' } };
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
  assert.equal(noticeTemplate({ kind: 'post' }), 'club_notice_message');
  assert.equal(noticeTemplate({}), 'club_notice_message');
  assert.equal(noticeTemplate({ kind: 'event' }), 'club_notice_event');
  assert.equal(noticeTemplate({ kind: 'event', notice: 'meetup' }), 'club_notice_meetup');
  assert.equal(noticeTemplate({ kind: 'poll', notice: 'opportunity' }), 'club_notice_opportunity');
  assert.equal(postInputSchema.safeParse({ title: 'ملتقى', notice: 'meetup' }).success, true);
  assert.equal(postInputSchema.safeParse({ title: 'ملتقى', notice: 'promo' }).success, false);
});

test('M287: the chosen notice goes out where Meta approved it; elsewhere the older notice still carries the message', async () => {
  const { service, sent } = build();
  const ar = await service.sendNotice('admin_message', { phone: '0558328701', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:ar', template: 'club_notice_meetup' });
  const en = await service.sendNotice('admin_message', { phone: '0558328702', lang: 'en', name: 'Lana Carter', ref: 'm287:en', template: 'club_notice_meetup' });
  const missing = await service.sendNotice('admin_message', { phone: '0558328703', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:none', template: 'club_notice_update' });
  assert.deepEqual([ar.channel, en.channel, missing.channel], ['whatsapp', 'whatsapp', 'whatsapp']);
  assert.deepEqual(sent, ['club_notice_meetup', 'club_account_notice', 'club_account_notice']);
});

test('M287: the plain management message uses its new template only while Meta keeps it Utility', async () => {
  const { service, sent } = build();
  await service.sendNotice('admin_message', { phone: '0558328704', lang: 'ar', name: 'سلطان العتيبي', ref: 'm287:msg-ar', template: 'club_notice_message' });
  await service.sendNotice('admin_message', { phone: '0558328705', lang: 'en', name: 'Lana Carter', ref: 'm287:msg-en', template: 'club_notice_message' });
  assert.deepEqual(sent, ['club_notice_message', 'club_account_notice']);
});
