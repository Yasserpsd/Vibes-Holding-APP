import type { FastifyPluginAsync } from 'fastify';

import { downloadPage, storeUrlFor } from './applink.js';

/**
 * M312 deep links (owner, 2026-12-01: «لما ابعت رسالة توديني مباشر علي التطبيق للجزء الخاص فيها»).
 *
 * `https://api.vibesholdingsa.com/go/<in-app path>` — e.g. /go/news (the inbox), /go/posts/12, /go/persona.
 * - App installed (a binary with M312's associated domain / verified App Link): the phone opens the APP on that
 *   screen and this server never sees the tap.
 * - App not installed (or an older binary without the link): the browser lands here and is sent straight to the
 *   store for its phone, exactly like /app (owner: «يقري نوع جوالي ويوديني مباشر علي صفحة التحميل»); a desktop gets
 *   the bilingual download page.
 *
 * The two files below let iOS and Android trust this host for the app. Their values are public by design.
 */

export const APPLE_TEAM_ID = '2A6QQ55CX3';
export const APP_BUNDLE_IDS = ['com.vcmem.investorsclub', 'com.vcmem.investorsclub.preview'];
/** The fixed part of every WhatsApp URL button that opens a screen (templates file it as `…/go/{{1}}`). */
export const APP_LINK_BASE = 'https://api.vibesholdingsa.com/go/';

/**
 * SHA-256 fingerprints of the keys that sign the store app: Google Play App Signing (what members install) and the
 * upload key (internal-testing installs). More, for the `.preview` id or a local debug build, come from
 * `APP_LINK_ANDROID_EXTRA` = `package=AA:BB:…,package=CC:…` (test server only).
 */
const STORE_SHA256: string[] = [
  // Play App Signing, read from Play Console → App signing on 2026-12-01. The key was upgraded on 2026-10-15 and
  // most installs still carry the previous one, so both are listed (the next upgrade is allowed from 2027-10-15).
  '15:F0:47:24:F9:0A:B2:91:31:D5:A9:52:A2:FB:35:B9:FD:DF:A2:A5:C2:6C:C6:69:BD:F4:91:71:C1:18:48:90', // current, classical
  '41:97:BA:65:05:4A:41:7A:23:7C:72:F3:EA:CD:89:3E:9B:2C:2F:1D:01:79:87:BA:74:64:3D:60:7A:A6:D6:A0', // current, post-quantum
  '84:8C:A5:B9:D9:ED:0F:DB:16:A2:0D:35:8A:FC:56:66:CC:6E:81:2F:7E:6F:75:EB:81:9C:66:83:9F:1A:6C:9A', // previous (Play's own snippet)
  '32:BE:61:AA:A4:6B:E4:3C:61:60:8D:F8:49:96:52:17:E4:48:96:04:CB:F9:4E:4A:4D:2E:88:79:2A:AF:1B:49', // upload key
];

export function assetLinks(extra = process.env.APP_LINK_ANDROID_EXTRA ?? ''): unknown[] {
  const byPackage = new Map<string, string[]>();
  if (STORE_SHA256.length) byPackage.set('com.vcmem.investorsclub', [...STORE_SHA256]);
  for (const entry of extra.split(',')) {
    const [name, print] = entry.split('=').map((part) => part.trim());
    if (!name || !print || !APP_BUNDLE_IDS.includes(name) || !/^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/.test(print)) continue;
    byPackage.set(name, [...(byPackage.get(name) ?? []), print.toUpperCase()]);
  }
  return [...byPackage].map(([name, prints]) => ({
    // M365-2: `get_login_creds` lets the app use the passkeys saved for this host (Android Credential Manager).
    relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: name, sha256_cert_fingerprints: prints },
  }));
}

/**
 * M365-2: every fingerprint that may sign an installed copy of the app (the store keys above, plus the test
 * server's extras). A passkey answer from Android names its signing key as the origin; auth/passkeys.ts accepts these.
 */
export function androidFingerprints(extra = process.env.APP_LINK_ANDROID_EXTRA ?? ''): string[] {
  return (assetLinks(extra) as { target: { sha256_cert_fingerprints: string[] } }[]).flatMap((entry) => entry.target.sha256_cert_fingerprints);
}

export function appleAppSiteAssociation(): unknown {
  const appIDs = APP_BUNDLE_IDS.map((id) => `${APPLE_TEAM_ID}.${id}`);
  return {
    applinks: {
      apps: [],
      // `appIDs` + `components` for iOS 13+, `appID` + `paths` for the older reader.
      details: appIDs.map((appID) => ({ appID, appIDs: [appID], paths: ['/go', '/go/*'], components: [{ '/': '/go' }, { '/': '/go/*' }] })),
    },
    // M365-2: the apps that may create and use passkeys for this host (`webcredentials:<host>` in the app's entitlements).
    webcredentials: { apps: appIDs },
  };
}

/** The in-app path a WhatsApp button opens: `/posts/12` → `posts/12` (what follows APP_LINK_BASE). */
export function appLink(screen: string): string {
  return `${APP_LINK_BASE}${screen.replace(/^\/+/, '')}`;
}

export const deepLinkRoutes: FastifyPluginAsync = async (app) => {
  const json = (body: unknown) => JSON.stringify(body);
  for (const path of ['/.well-known/apple-app-site-association', '/apple-app-site-association']) {
    app.get(path, (_request, reply) => reply.header('content-type', 'application/json').header('cache-control', 'public, max-age=3600').send(json(appleAppSiteAssociation())));
  }
  app.get('/.well-known/assetlinks.json', (_request, reply) =>
    reply.header('content-type', 'application/json').header('cache-control', 'public, max-age=3600').send(json(assetLinks())),
  );
  const toStore = (request: { headers: Record<string, unknown> }, reply: import('fastify').FastifyReply) => {
    void reply.header('cache-control', 'no-store');
    const target = storeUrlFor(String(request.headers['user-agent'] ?? ''));
    if (target) return reply.redirect(target, 302);
    return reply.header('content-type', 'text/html; charset=utf-8').send(downloadPage());
  };
  app.get('/go', toStore);
  app.get('/go/*', toStore);
};
