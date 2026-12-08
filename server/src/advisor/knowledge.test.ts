import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryKV } from '../store.js';
import type { SessionRecord } from '../auth/sessions.js';
import { KNOWLEDGE, KNOWLEDGE_HEADER, fold, knowledgeFor } from './knowledge.js';
import { AdvisorService, SERVER_BLOCKS_MAX } from './service.js';

const topicsOf = (message: string): string[] => KNOWLEDGE.filter((topic) => topic.match.test(fold(message))).map((topic) => topic.key);

test('M339: the questions members type in Saudi dialect find their app-guide topic', () => {
  // The production scenarios 24–32 (server/scripts/m150-scenarios.json), as typed.
  assert.deepEqual(topicsOf('ابي اتواصل مع مستثمرين من اعضاء النادي كيف؟'), ['directory']);
  assert.deepEqual(topicsOf('وش هي عضوية شركاء النجاح وكم مدتها؟'), ['success_partners']);
  assert.deepEqual(topicsOf('اللقاء مليان وش اسوي؟'), ['waitlist']);
  assert.deepEqual(topicsOf('ابي احجز غرفة الاجتماعات بكرة العصر'), ['hq_room']);
  assert.deepEqual(topicsOf('ابي انشر مشروعي في بنك المشاريع'), ['success_partners']);
  assert.deepEqual(topicsOf('كيف اضيف بطاقة العضوية للمحفظة في جوالي؟'), ['wallet_card']);
  // Spelling variants and English.
  assert.deepEqual(topicsOf('وين ألقى دليل الأعضاء؟'), ['directory']);
  assert.deepEqual(topicsOf('أبغى أنضم لقائمة الإنتظار'), ['waitlist']);
  assert.deepEqual(topicsOf('How do I add my card to Apple Wallet?'), ['wallet_card']);
  assert.deepEqual(topicsOf('I want to publish my startup'), ['success_partners']);
});

test('M339: a question about something else carries no guide', () => {
  for (const message of [
    'السلام عليكم',
    'ابغى مشروع مطاعم في الرياض براس مال صغير',
    // A project's founder is reached by unlocking the project, never through the members directory.
    'كيف اتواصل مع مؤسس المشروع؟',
    // The hours balance at the headquarters is also called a wallet: not the phone's wallet card.
    'كم باقي في محفظة الساعات؟',
    'وش الجديد في النادي هالاسبوع؟',
    '',
  ]) {
    assert.deepEqual(topicsOf(message), [], message);
    assert.equal(knowledgeFor(message), '', message);
  }
});

test('M339: the guide block is headed, short, and never carries a price, a number or a link', () => {
  const block = knowledgeFor('ابي اتواصل مع مستثمرين من اعضاء النادي كيف؟');
  assert.ok(block.startsWith(KNOWLEDGE_HEADER));
  assert.ok(block.includes('طلب تواصل'));
  // Two topics at most, however many the message touches.
  const many = knowledgeFor('دليل الأعضاء وشركاء النجاح وقائمة الانتظار وغرفة الاجتماعات');
  assert.equal(many.split('\n').filter((line) => line.startsWith('• ')).length, 2);
  // No room for a useful sentence: nothing at all, never a cut heading.
  assert.equal(knowledgeFor('دليل الأعضاء', 60), '');
  assert.ok(knowledgeFor('دليل الأعضاء', 300).length <= 300);
  for (const topic of KNOWLEDGE) {
    assert.ok(!/https?:|ريال|مجان|\+?\d{7,}/.test(topic.text), topic.key);
    assert.ok(topic.text.length <= 560, `${topic.key} is ${topic.text.length} chars`);
  }
});

test('M339: the guide rides with the message, and the server blocks stay short enough for the fast model', async () => {
  const sent: Record<string, unknown>[] = [];
  const hub = {
    call: async (op: string, body: Record<string, unknown>) => {
      if (op === 'config') return { config: {} };
      sent.push(body);
      return { message_id: 5, waiting: true };
    },
  };
  const log = { warn: () => undefined, info: () => undefined, error: () => undefined };
  const service = new AdvisorService({ hub: hub as never, projects: null as never, news: null as never, kv: new MemoryKV(), log: log as never });
  const session = { uuid: 'u-7', contactId: 7 } as SessionRecord;

  await service.send(session, 'وش هي عضوية شركاء النجاح وكم مدتها؟', null, '127.0.0.1');
  const focus = sent[0]?.context as { type: string; id: string; text: string };
  assert.equal(focus.type, 'screen');
  assert.ok(focus.text.includes(KNOWLEDGE_HEADER));
  assert.ok(focus.text.includes('360 يومًا'));
  assert.ok(focus.text.length <= SERVER_BLOCKS_MAX);
  assert.equal(sent[0]?.page_title, 'تطبيق نادي المستثمرين');

  // Nothing is added to a message the guide has no topic for.
  await service.send(session, 'السلام عليكم', null, '127.0.0.1');
  assert.equal(sent[1]?.context, undefined);
});
