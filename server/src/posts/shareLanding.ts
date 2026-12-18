import type { FastifyPluginAsync } from 'fastify';

import { APP_STORE_BADGE, PLAY_STORE_BADGE } from '../legal/badges.js';
import { APP_STORE_URL, PLAY_STORE_URL, storeUrlFor } from '../legal/applink.js';
import { CLUB_LOGO_URL, escapeHtml } from '../mail/royal.js';
import { isPreviewBot } from '../projectsBank/shareLanding.js';
import { audienceOf, localMedia, type Post } from './service.js';

/**
 * M366 «مشاركة رسالة الإدارة» (owner, 2026-12-18: «اي رسالة من الإدارة اقدر اشيرها علي لينكدان… اكس… واتس اب»):
 * `https://api.vibesholdingsa.com/go/posts/<id>` — the link the post screen shares.
 *
 * - App installed: the phone opens the app on `/posts/<id>` (M312 associated domain) and this server never sees the tap.
 * - A phone without the app: straight to its store, exactly like every other `/go` link.
 * - A link-preview robot (LinkedIn, X, WhatsApp…) and a desktop browser: the club page below with the message's
 *   title, a short excerpt and its cover as the og tags.
 *
 * Privacy (owner, 2026-12-08, «member-privacy-first»): only a published message for everyone or for a category is
 * shown. A message for one member or a chosen list, the unproven-number reminder, a poll, a draft or an unknown id
 * all get the club's generic page — the same page, so nobody can tell from outside which ids exist.
 */

/** A message whose words may leave the app: published, not a poll, and not addressed to named members. */
export function isShareablePost(post: Pick<Post, 'status' | 'kind' | 'audience'>): boolean {
  if (post.status !== 'published' || post.kind === 'poll') return false;
  return !['member', 'members', 'unverified'].includes(audienceOf(post).type);
}

export type SharedPost = { title: string; titleEn: string | null; excerpt: string; excerptEn: string | null; image: string | null };

/** Plain text from the owner's structured body (headings, bullets, emphasis marks dropped), cut on a word. */
export function excerptOf(body: string, max = 200): string {
  const plain = body
    .replace(/^\s*(#{1,6}|[-*•▪◆●]|\d+[.)-])\s+/gm, '')
    .replace(/[*_`>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

export function sharedPostOf(post: Post, publicUrl: string): SharedPost {
  const cover = localMedia(post, 'ar').cover || post.images[0] || null;
  const image = cover ? (/^https?:\/\//i.test(cover) ? cover : `${publicUrl.replace(/\/+$/, '')}/${cover.replace(/^\/+/, '')}`) : null;
  const titleEn = post.en?.title?.trim() || null;
  const excerptEn = post.en?.body ? excerptOf(post.en.body) : null;
  return {
    title: post.title,
    titleEn: titleEn && titleEn !== post.title ? titleEn : null,
    excerpt: excerptOf(post.body),
    excerptEn: excerptEn || null,
    image,
  };
}

const LEAD_AR = 'رسالة من إدارة نادي Investors Club. افتحها في التطبيق لقراءتها كاملة.';
const LEAD_EN = 'A message from the Investors Club management. Open it in the app to read it in full.';

/** The page behind a shared message link; `post` null = the club's generic page. */
export function postShareLandingPage(post: SharedPost | null): string {
  const e = escapeHtml;
  const ogTitle = post ? `${post.title} — Investors Club` : 'Investors Club — رسالة من الإدارة · Management message';
  const ogDescription = post?.excerpt || `${LEAD_AR} ${LEAD_EN}`;
  const image = post?.image ?? CLUB_LOGO_URL;
  const card = post?.image ? 'summary_large_image' : 'summary';
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(ogTitle)}</title>
<meta name="description" content="${e(ogDescription)}">
<meta name="robots" content="noindex">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Investors Club">
<meta property="og:title" content="${e(ogTitle)}">
<meta property="og:description" content="${e(ogDescription)}">
<meta property="og:image" content="${e(image)}">
<meta property="og:locale" content="ar_SA">
<meta property="og:locale:alternate" content="en_US">
<meta name="twitter:card" content="${card}">
<meta name="twitter:title" content="${e(ogTitle)}">
<meta name="twitter:description" content="${e(ogDescription)}">
<meta name="twitter:image" content="${e(image)}">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap">
<style>
body{margin:0;background:#fff;color:#0d274a;font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.card{max-width:520px;width:100%;text-align:center;border:1px solid #e7ad3f;border-radius:24px;padding:28px 24px;box-shadow:0 24px 60px rgba(13,39,74,.12)}
.logo{width:96px;height:96px;object-fit:contain;display:block;margin:0 auto 12px}
.cover{width:100%;border-radius:16px;display:block;margin:0 0 14px;max-height:320px;object-fit:cover}
.label{display:inline-block;font-size:12.5px;font-weight:600;color:#b9821c;border:1px solid #e7ad3f;border-radius:999px;padding:3px 12px;margin-bottom:12px}
h1{font-size:21px;margin:0 0 4px;line-height:1.5}
h2{font-size:16px;font-weight:600;margin:0 0 10px;direction:ltr}
.excerpt{font-size:14.5px;line-height:1.9;color:#2d3748;margin:6px 0 14px;text-align:start}
.excerpt.en{direction:ltr;text-align:left}
p{font-size:14px;line-height:1.8;color:#4A5568;margin:0 0 4px}
p.en{direction:ltr;font-size:13px;margin-bottom:16px}
.badges{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin:8px 0 10px}
.badges a{line-height:0}.badges img{height:48px;width:auto;border-radius:8px}
.hint{font-size:12px;color:#718096;margin-top:8px}
</style></head><body>
<div class="card">
${post?.image ? `<img class="cover" alt="" src="${e(post.image)}">` : `<img class="logo" alt="Investors Club" src="${e(CLUB_LOGO_URL)}">`}
<div class="label">رسالة من الإدارة · Management message</div>
${
  post
    ? `<h1 dir="auto">${e(post.title)}</h1>\n${post.titleEn ? `<h2>${e(post.titleEn)}</h2>\n` : ''}${post.excerpt ? `<div class="excerpt" dir="auto">${e(post.excerpt)}</div>\n` : ''}${post.excerptEn ? `<div class="excerpt en">${e(post.excerptEn)}</div>\n` : ''}`
    : '<h1>Investors Club</h1>\n'
}<p>${e(LEAD_AR)}</p>
<p class="en">${e(LEAD_EN)}</p>
<div class="badges">
<a href="${APP_STORE_URL}" aria-label="App Store"><img alt="Download on the App Store" src="${APP_STORE_BADGE}"></a>
<a href="${PLAY_STORE_URL}" aria-label="Google Play"><img alt="Get it on Google Play" src="${PLAY_STORE_BADGE}"></a>
</div>
<div class="hint">اضغط على الشعار للتحميل · Tap the badge to download</div>
</div></body></html>`;
}

export type PostShareOptions = { getPost: (id: string) => Promise<Post | null>; publicUrl: string };

export const postShareRoutes: FastifyPluginAsync<PostShareOptions> = async (app, { getPost, publicUrl }) => {
  app.get<{ Params: { id: string } }>('/go/posts/:id', async (request, reply) => {
    // The answer depends on the User-Agent: never cached by a CDN or a proxy.
    void reply.header('cache-control', 'no-store');
    const userAgent = String(request.headers['user-agent'] ?? '');
    if (!isPreviewBot(userAgent)) {
      const store = storeUrlFor(userAgent);
      if (store) return reply.redirect(store, 302);
    }
    const id = String(request.params.id ?? '').slice(0, 80);
    const post = /^[\w-]+$/.test(id) ? await getPost(id).catch(() => null) : null;
    const shared = post && isShareablePost(post) ? sharedPostOf(post, publicUrl) : null;
    return reply.header('content-type', 'text/html; charset=utf-8').send(postShareLandingPage(shared));
  });
};
