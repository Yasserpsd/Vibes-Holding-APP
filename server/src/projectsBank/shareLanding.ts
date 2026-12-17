import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { APP_STORE_BADGE, PLAY_STORE_BADGE } from '../legal/badges.js';
import { APP_STORE_URL, PLAY_STORE_URL, storeUrlFor } from '../legal/applink.js';
import { CLUB_LOGO_URL, escapeHtml } from '../mail/royal.js';
import { localizeProject } from './lang.js';
import { stripContacts } from './redact.js';
import type { PublicProject } from './types.js';

/**
 * M365-11 «مشاركة مشروع»: `https://api.vibesholdingsa.com/go/project/<id>` — the link the project page shares.
 *
 * - App installed (store builds with M312's associated domain / verified App Link): the phone opens the app on
 *   `/project/<id>` and this server never sees the tap (app `lib/deepLink.ts` already maps `/go/<path>`; a signed-out
 *   member signs in first, then `DeepLinkResume` lands him on the project).
 * - A phone without the app: straight to its store, exactly like every other `/go` link (owner, M312).
 * - A link-preview robot (WhatsApp, X, Telegram, iMessage…) and a desktop browser: the bilingual club page below, with
 *   its title / og tags.
 *
 * Hard rule 4: this page and its preview carry the club branding, the project's public name and its sector — the two
 * things the bank shows every visitor who has not unlocked anything — and nothing else of the project: no founder
 * name, no description, no photo, no contact, no deck. Built from those two fields only, never from the whole record.
 */

/** Link-preview robots: they read the og tags and never follow a store redirect usefully. */
const PREVIEW_BOT =
  /facebookexternalhit|Facebot|WhatsApp|Twitterbot|TelegramBot|Slackbot|LinkedInBot|Discordbot|SkypeUriPreview|Applebot|Googlebot|bingbot|Pinterest|redditbot|Embedly|vkShare|Snapchat|Iframely|Viber|Line\/|KakaoTalk|Google-InspectionTool/i;

export function isPreviewBot(userAgent: string): boolean {
  return PREVIEW_BOT.test(userAgent);
}

/** The only project data the shared page may show (rule 4): the public name and the sector, in Arabic and English. */
export type SharedProject = { title: string; titleEn: string | null; sector: string | null; sectorEn: string | null };

export function sharedProjectOf(project: PublicProject): SharedProject {
  const english = localizeProject(project, 'en');
  const clean = (value: string | null | undefined): string | null => {
    const text = stripContacts(value ?? '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, 140) : null;
  };
  const title = clean(project.title) ?? '';
  const titleEn = clean(english.title);
  const sector = clean(project.sector?.name);
  const sectorEn = clean(english.sector?.name);
  return { title, titleEn: titleEn && titleEn !== title ? titleEn : null, sector, sectorEn: sectorEn && sectorEn !== sector ? sectorEn : null };
}

const LEAD_AR = 'فرصة شراكة في بنك المشاريع لدى نادي Investors Club. افتحها في التطبيق للاطلاع على تفاصيلها.';
const LEAD_EN = 'A partnership opportunity in the Investors Club Projects Bank. Open it in the app to see its details.';

/** The page behind a shared project link; `project` null = the club's generic page (unknown id, feed not loaded yet). */
export function shareLandingPage(project: SharedProject | null): string {
  const e = escapeHtml;
  const ogTitle = project ? `${project.title}${project.titleEn ? ` · ${project.titleEn}` : ''} — Investors Club` : 'Investors Club — بنك المشاريع · Projects Bank';
  const ogDescription = `${LEAD_AR} ${LEAD_EN}`;
  const sectorLine = project && (project.sector || project.sectorEn) ? [project.sector, project.sectorEn].filter(Boolean).join(' · ') : '';
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(ogTitle)}</title>
<meta name="description" content="${e(ogDescription)}">
<meta name="robots" content="noindex">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Investors Club">
<meta property="og:title" content="${e(ogTitle)}">
<meta property="og:description" content="${e(ogDescription)}">
<meta property="og:image" content="${e(CLUB_LOGO_URL)}">
<meta property="og:locale" content="ar_SA">
<meta property="og:locale:alternate" content="en_US">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${e(ogTitle)}">
<meta name="twitter:description" content="${e(ogDescription)}">
<meta name="twitter:image" content="${e(CLUB_LOGO_URL)}">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap">
<style>
body{margin:0;background:#fff;color:#0d274a;font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.card{max-width:460px;width:100%;text-align:center;border:1px solid #e7ad3f;border-radius:24px;padding:32px 26px;box-shadow:0 24px 60px rgba(13,39,74,.12)}
.logo{width:120px;height:120px;object-fit:contain;display:block;margin:0 auto 14px}
.label{display:inline-block;font-size:12.5px;font-weight:600;color:#b9821c;border:1px solid #e7ad3f;border-radius:999px;padding:3px 12px;margin-bottom:12px}
h1{font-size:21px;margin:0 0 4px;line-height:1.5}
h2{font-size:16px;font-weight:600;margin:0 0 10px;direction:ltr}
.sector{font-size:13.5px;color:#4A5568;margin:0 0 14px}
p{font-size:14px;line-height:1.8;color:#4A5568;margin:0 0 4px}
p.en{direction:ltr;font-size:13px;margin-bottom:16px}
.badges{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin:8px 0 10px}
.badges a{line-height:0}.badges img{height:48px;width:auto;border-radius:8px}
.hint{font-size:12px;color:#718096;margin-top:8px}
</style></head><body>
<div class="card">
<img class="logo" alt="Investors Club" src="${e(CLUB_LOGO_URL)}">
<div class="label">بنك المشاريع · Projects Bank</div>
${project ? `<h1 dir="auto">${e(project.title)}</h1>\n${project.titleEn ? `<h2>${e(project.titleEn)}</h2>\n` : ''}${sectorLine ? `<div class="sector">${e(sectorLine)}</div>\n` : ''}` : '<h1>Investors Club</h1>\n'}<p>${e(LEAD_AR)}</p>
<p class="en">${e(LEAD_EN)}</p>
<div class="badges">
<a href="${APP_STORE_URL}" aria-label="App Store"><img alt="Download on the App Store" src="${APP_STORE_BADGE}"></a>
<a href="${PLAY_STORE_URL}" aria-label="Google Play"><img alt="Get it on Google Play" src="${PLAY_STORE_BADGE}"></a>
</div>
<div class="hint">اضغط على الشعار للتحميل · Tap the badge to download</div>
</div></body></html>`;
}

export type ShareLandingOptions = { getProject: (id: number) => PublicProject | null };

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

export const projectShareRoutes: FastifyPluginAsync<ShareLandingOptions> = async (app, { getProject }) => {
  app.get('/go/project/:id', (request, reply) => {
    // The answer depends on the User-Agent: never cached by a CDN or a proxy.
    void reply.header('cache-control', 'no-store');
    const userAgent = String(request.headers['user-agent'] ?? '');
    if (!isPreviewBot(userAgent)) {
      const store = storeUrlFor(userAgent);
      if (store) return reply.redirect(store, 302);
    }
    const params = idParamSchema.safeParse(request.params);
    const project = params.success ? getProject(params.data.id) : null;
    return reply.header('content-type', 'text/html; charset=utf-8').send(shareLandingPage(project ? sharedProjectOf(project) : null));
  });
};
