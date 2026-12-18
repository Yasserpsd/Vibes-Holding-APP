/**
 * M312 deep links (owner, 2026-12-01): a WhatsApp button or any shared link `https://api.vibesholdingsa.com/go/<path>`
 * opens the app on that screen. The phone hands the app the URL (iOS Universal Link / Android App Link), expo-router
 * passes it through `+native-intent.tsx`, and this file turns it into the in-app path — the same paths the push
 * notifications use (`/posts/12`, `/persona`, `/membership`…).
 *
 * When the app must first show the gate (a visitor who has not signed in yet), the path waits here and
 * `DeepLinkResume` opens it the moment the gate lets him in — the member still lands on the linked screen.
 */

const LINK_HOSTS = ['api.vibesholdingsa.com', 'api-test.vibesholdingsa.com'];
/**
 * Short names that read better in a message than the route itself. The inbox is the «news» TAB: a bare /news would
 * open the separate news page (news/index.tsx), so the tab is named with its group.
 */
const ALIASES: Record<string, string> = { home: '/', inbox: '/(tabs)/news', category: '/persona', account: '/account' };
/** Screens a link may never open directly (they belong to a flow that starts elsewhere). */
const BLOCKED = new Set(['auth', 'checkout', 'welcome', 'portal', '_sitemap', '+not-found']);
/** A link older than this is not opened after a sign-in (the member has moved on). */
const PENDING_TTL_MS = 30 * 60_000;

/** The in-app path behind a deep link, or null when the URL is not one of ours. */
export function linkTarget(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let path = raw.trim();
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(path);
  if (url) {
    const [, scheme = '', host = '', rest = ''] = url;
    if (/^https?$/i.test(scheme)) {
      if (!LINK_HOSTS.includes(host.toLowerCase())) return null;
      path = rest;
    } else {
      // investorsclub://go/posts/12 — the custom scheme reads the first segment as the host.
      path = `/${host}${rest}`;
    }
  }
  const go = /^\/go(?:\/([^#]*))?$/.exec(path.split('#')[0] ?? '');
  if (!go) return null;
  const inner = (go[1] ?? '').replace(/^\/+/, '');
  const [route = '', query] = inner.split('?', 2);
  const clean = route.replace(/\/+$/, '');
  if (!clean) return '/';
  const alias = ALIASES[clean.toLowerCase()];
  if (alias) return alias;
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(clean) || BLOCKED.has(clean.split('/')[0] ?? '')) return '/';
  return `/${clean}${query ? `?${query}` : ''}`;
}

let pending: { target: string; at: number } | null = null;
const listeners = new Set<() => void>();

export function rememberLink(target: string): void {
  pending = { target, at: Date.now() };
  for (const listener of listeners) listener();
}

/** The link still waiting to be opened (expired ones are dropped). */
export function pendingLink(): string | null {
  if (pending && Date.now() - pending.at > PENDING_TTL_MS) pending = null;
  return pending?.target ?? null;
}

export function clearLink(target: string): void {
  if (pending?.target === target) pending = null;
}

export function onLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * M365-11 «مشاركة مشروع»: the link a shared project travels as — `/go/project/<id>`, which `linkTarget` opens as
 * `/project/<id>` (a phone without the app lands on its store, a link preview shows the club's page: server
 * `projectsBank/shareLanding.ts`). The test API's host when this build talks to it, so a test link opens the test app.
 */
export function projectShareUrl(projectId: number, apiBaseUrl: string | undefined): string {
  const host = /^https:\/\/([^/:]+)/i.exec(apiBaseUrl ?? '')?.[1]?.toLowerCase();
  const base = host && LINK_HOSTS.includes(host) ? `https://${host}` : `https://${LINK_HOSTS[0]}`;
  return `${base}/go/project/${projectId}`;
}

/**
 * M366 «مشاركة رسالة الإدارة»: `/go/posts/<id>`, opened by `linkTarget` as `/posts/<id>`; the server's page behind it
 * (`posts/shareLanding.ts`) gives LinkedIn / X / WhatsApp the message's title, excerpt and cover. Same host rule as above.
 */
export function postShareUrl(postId: string, apiBaseUrl: string | undefined): string {
  const host = /^https:\/\/([^/:]+)/i.exec(apiBaseUrl ?? '')?.[1]?.toLowerCase();
  const base = host && LINK_HOSTS.includes(host) ? `https://${host}` : `https://${LINK_HOSTS[0]}`;
  return `${base}/go/posts/${encodeURIComponent(postId)}`;
}
