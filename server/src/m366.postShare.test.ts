import assert from 'node:assert/strict';
import { test } from 'node:test';

import Fastify from 'fastify';

import { deepLinkRoutes } from './legal/deeplink.js';
import { excerptOf, isShareablePost, postShareRoutes } from './posts/shareLanding.js';
import type { Post } from './posts/service.js';

// M366 «مشاركة رسالة الإدارة»: /go/posts/<id> — phones without the app go to their store; LinkedIn / X / WhatsApp
// robots and desktops get the club page whose og tags carry the message's title, excerpt and cover. A message for one
// member, a chosen list, the unproven-number reminder, a poll or a draft gets the generic page, exactly like an unknown id.

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; SM-S918B)';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const BOTS = ['LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)', 'Twitterbot/1.0', 'WhatsApp/2.24.25.78 A'];

function post(id: string, extra: Partial<Post> = {}): Post {
  return {
    id,
    title: `عنوان الرسالة ${id}`,
    body: `## ترحيب\n- نص الرسالة ${id} للأعضاء **كافة**.`,
    links: [],
    cover: `https://cdn.m366.test/${id}.jpg`,
    images: [],
    youtubeId: null,
    status: 'published',
    pinned: false,
    author: 'admin-secret-author',
    createdAt: '2026-12-18T08:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    publishedAt: '2026-12-18T08:00:00.000Z',
    notifiedAt: null,
    kind: 'post',
    audience: { type: 'all' },
    ...extra,
  };
}

const POSTS: Record<string, Post> = {
  everyone: post('everyone', { en: { title: 'Message title', body: 'The message text for all members.', place: null } }),
  category: post('category', { audience: { type: 'persona', persona: 'investor' }, cover: '/media/category.jpg' }),
  member: post('member', { audience: { type: 'member', contactId: 77, name: 'اسم العضو الخاص' } }),
  list: post('list', { audience: { type: 'members', members: [{ contactId: 78, name: 'عضو في القائمة' }] } }),
  unverified: post('unverified', { audience: { type: 'unverified' } }),
  poll: post('poll', { kind: 'poll' }),
  draft: post('draft', { status: 'draft', publishedAt: null }),
};

async function serve() {
  const app = Fastify();
  await app.register(postShareRoutes, { getPost: async (id) => POSTS[id] ?? null, publicUrl: 'https://api-test.m366.test/' });
  await app.register(deepLinkRoutes);
  return app;
}

test('M366: a phone without the app goes to its store; robots and desktops get the message page with og tags', async () => {
  const app = await serve();
  try {
    const iphone = await app.inject({ method: 'GET', url: '/go/posts/everyone', headers: { 'user-agent': IPHONE } });
    assert.equal(iphone.statusCode, 302);
    assert.match(String(iphone.headers.location), /^https:\/\/apps\.apple\.com\//);
    const android = await app.inject({ method: 'GET', url: '/go/posts/everyone', headers: { 'user-agent': ANDROID } });
    assert.match(String(android.headers.location), /^https:\/\/play\.google\.com\//);
    for (const ua of [...BOTS, DESKTOP]) {
      const page = await app.inject({ method: 'GET', url: '/go/posts/everyone', headers: { 'user-agent': ua } });
      assert.equal(page.statusCode, 200, ua);
      assert.equal(page.headers['cache-control'], 'no-store');
      assert.match(page.body, /<meta property="og:title" content="عنوان الرسالة everyone — Investors Club">/);
      assert.match(page.body, /<meta property="og:description" content="ترحيب نص الرسالة everyone للأعضاء كافة.">/);
      assert.match(page.body, /<meta property="og:image" content="https:\/\/cdn\.m366\.test\/everyone\.jpg">/);
      assert.match(page.body, /summary_large_image/);
      assert.match(page.body, /Message title/);
      assert.ok(!page.body.includes('admin-secret-author'), 'the author never leaves');
    }
    // A category message is shareable too; a relative cover becomes absolute on the server's own address.
    const category = await app.inject({ method: 'GET', url: '/go/posts/category', headers: { 'user-agent': BOTS[0] } });
    assert.match(category.body, /og:image" content="https:\/\/api-test\.m366\.test\/media\/category\.jpg"/);
    // Other /go links keep M312's behaviour.
    const news = await app.inject({ method: 'GET', url: '/go/news', headers: { 'user-agent': IPHONE } });
    assert.equal(news.statusCode, 302);
  } finally {
    await app.close();
  }
});

test('M366: a message for named members, the reminder, a poll, a draft and an unknown id show only the generic page', async () => {
  const app = await serve();
  try {
    const generic = (await app.inject({ method: 'GET', url: '/go/posts/nothing-here', headers: { 'user-agent': BOTS[2] } })).body;
    for (const id of ['member', 'list', 'unverified', 'poll', 'draft']) {
      const page = await app.inject({ method: 'GET', url: `/go/posts/${id}`, headers: { 'user-agent': BOTS[2] } });
      assert.equal(page.statusCode, 200);
      assert.equal(page.body, generic, `${id}: the same page as an unknown id`);
      assert.ok(!page.body.includes(`عنوان الرسالة ${id}`) && !page.body.includes(`${id}.jpg`), `${id}: nothing of the message`);
      assert.ok(!page.body.includes('اسم العضو الخاص') && !page.body.includes('عضو في القائمة'));
    }
    const odd = await app.inject({ method: 'GET', url: '/go/posts/%3Cscript%3E', headers: { 'user-agent': DESKTOP } });
    assert.equal(odd.statusCode, 200);
    assert.ok(!odd.body.includes('<script>'));
  } finally {
    await app.close();
  }
});

test('M366: shareable rule and excerpt', () => {
  assert.equal(isShareablePost(POSTS.everyone!), true);
  assert.equal(isShareablePost(POSTS.category!), true);
  assert.equal(isShareablePost({ status: 'published', kind: 'event', audience: { type: 'partners' } }), true);
  for (const id of ['member', 'list', 'unverified', 'poll', 'draft']) assert.equal(isShareablePost(POSTS[id]!), false, id);
  assert.equal(excerptOf('كلمة '.repeat(100), 30).endsWith('…'), true);
  assert.ok(excerptOf('كلمة '.repeat(100), 30).length <= 31);
});
