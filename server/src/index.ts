import { buildApp } from './app.js';
import { guardProcess } from './runtime.js';
import { loadConfig, loadDotEnv } from './config.js';
import { ensureAboutSeed } from './content/about.js';
import { ensureGoldenSeed } from './content/golden.js';
import { ensureGuideSeed } from './content/guide.js';
import { ensureHomeSeed } from './content/home.js';
import { ensureHqSeed } from './content/hq.js';
import { ensureMeetupsSeed } from './content/meetups.js';
import { ensureMembershipSeed } from './content/membership.js';
import { ensureServicesSeed } from './content/services.js';
import { ensureVideosSeed } from './content/videos.js';
import { ensureFormsSeed } from './forms/content.js';
import { ensureNewsSourcesSeed } from './news/sources.js';
import { ensurePartnersSeed } from './partners/service.js';
import { createKV } from './store.js';

loadDotEnv();
const config = loadConfig();
const kv = await createKV(config.DATABASE_URL);
const seeded = {
  golden: await ensureGoldenSeed(kv),
  membership: await ensureMembershipSeed(kv),
  home: await ensureHomeSeed(kv),
  services: await ensureServicesSeed(kv),
  about: await ensureAboutSeed(kv),
  hq: await ensureHqSeed(kv),
  videos: await ensureVideosSeed(kv),
  guide: await ensureGuideSeed(kv),
  forms: await ensureFormsSeed(kv),
  meetups: await ensureMeetupsSeed(kv),
  newsSources: await ensureNewsSourcesSeed(kv),
  partners: await ensurePartnersSeed(kv),
};
const { app, projects, golden, news, videos, media, sync, analytics, englishSweep, postsEnglish, projectsEnglish, marketAlerts } = await buildApp({ config, kv });
// A newer seed (for example the membership copy) is content the app should fetch again.
if (Object.values(seeded).some(Boolean)) await sync.bump('content');

app.log.info({ storage: config.DATABASE_URL ? 'postgres' : 'memory', seeded, hub: config.HUB_MODE }, 'storage ready');
await projects.start();
await projectsEnglish.start();
void projectsEnglish.run();
await golden.start();
await news.start();
await videos.start();
media.start();
analytics.start();
// M222 (owner, 2026-11-09): the advisor's daily push and the market alerts are off; they stay parked, never started.
// M316 (owner, 2026-12-01): the market alert runs again for gold alone — one push to everyone on the day gold moves
// sharply (the dashboard's «تنبيهات الأسواق» card holds its switch and its threshold; MARKET_ALERTS=0 stops it cold).
marketAlerts.start();
englishSweep.start();
postsEnglish.start();

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'shutting down');
  projects.stop();
  golden.stop();
  marketAlerts.stop();
  news.stop();
  videos.stop();
  media.stop();
  englishSweep.stop();
  postsEnglish.stop();
  projectsEnglish.stop();
  // The last seconds of counts reach the store before the pool closes.
  await analytics.stop();
  await app.close();
  await kv.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

// A failed background task is logged and counted; it no longer ends the process (runtime.ts).
guardProcess(app.log);

try {
  await app.listen({ port: config.PORT, host: config.HOST });
  app.log.info({ env: config.APP_ENV }, 'server started');
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
