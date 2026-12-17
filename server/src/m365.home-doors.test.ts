import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { FILM_DOOR_PERSONAS, type HomeFilmDoor } from './content/filmDoors.js';
import { HOME_CONTENT_KEY, HOME_SEED, type HomeContent } from './content/home.js';
import { appImages, DOOR_SLOTS, imageSlots, saveImage } from './content/images.js';
import { MOCK_CODE, MockHubClient } from './hub/mock.js';
import { MemoryKV } from './store.js';

/** M365-20: the doors under each persona's film (additive `personas.<p>.filmDoors`) and their dashboard photo slots. */

const kv = new MemoryKV();
const hub = new MockHubClient();
const config = loadConfig({ LOG_LEVEL: 'silent', HUB_MODE: 'mock', NEWS_REFRESH_MINUTES: '0', VIDEOS_REFRESH_MINUTES: '0' });
let app: Awaited<ReturnType<typeof buildApp>>['app'];

type Account = { token: string; id: number };
const accounts: Record<string, Account> = {};
const PHONES: Record<string, string> = {
  'entrepreneur:member': '0558318701',
  'entrepreneur:visitor': '0558318702',
  'neutral:member': '0558318703',
  'neutral:visitor': '0558318704',
  'investor:member': '0558318705',
  'investor:visitor': '0558318706',
};
const NAMES = ['يوسف الدوسري', 'خالد العتيبي', 'سعد القحطاني', 'فهد الشمري', 'ناصر الحربي', 'ماجد المطيري'];

before(async () => {
  app = (await buildApp({ config, kv, hub })).app;
  let index = 0;
  for (const persona of FILM_DOOR_PERSONAS) {
    for (const state of ['member', 'visitor'] as const) {
      const key = `${persona}:${state}`;
      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { name: NAMES[index], country: 'sa', phone: PHONES[key], email: `m365.home.${persona}.${state}@gmail.com`, password: 'secret123', persona, jobTitle: 'مدير شركة' },
      });
      index += 1;
      assert.equal(registered.statusCode, 200, registered.body);
      const verified = await app.inject({ method: 'POST', url: '/api/auth/verify', payload: { pendingToken: registered.json().pendingToken, code: MOCK_CODE } });
      const token = verified.json().token as string;
      const me = (await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${token}` } })).json().me as { id: number };
      if (state === 'member') {
        await hub.call('activate_member', { contact_id: me.id, days: 365, reference: `GPA.M365.${persona}`, product: 'club_membership_annual', store: 'PLAY_STORE' });
        const synced = await app.inject({ method: 'POST', url: '/api/membership/sync', payload: {}, headers: { authorization: `Bearer ${token}` } });
        assert.equal(synced.json().me.membership.status, 'active', key);
      }
      accounts[key] = { token, id: me.id };
    }
  }
});

after(async () => {
  await app.close();
});

const tokenOf = (key: string): string => {
  const account = accounts[key];
  assert.ok(account, key);
  return account.token;
};
const home = async (lang?: string, token?: string) => {
  const headers: Record<string, string> = {};
  if (lang) headers['x-app-lang'] = lang;
  if (token) headers.authorization = `Bearer ${token}`;
  const reply = await app.inject({ method: 'GET', url: '/api/home', headers });
  assert.equal(reply.statusCode, 200, reply.body);
  return reply.json() as HomeContent;
};
const doors = (block: HomeContent, persona: string): HomeFilmDoor[] | undefined => block.personas?.[persona as 'neutral']?.filmDoors;
const shape = (list: HomeFilmDoor[] | undefined) => (list ?? []).map((door) => [door.key, door.look, door.slot, door.route]);

const EXPECTED: Record<string, (string | null)[][]> = {
  entrepreneur: [
    ['success-partners', 'gold', null, '/service/success-partners'],
    ['app-publish', 'gold', null, '/service/app-publish'],
  ],
  neutral: [
    ['success-partners', 'tile', 'home.door.partners', '/service/success-partners'],
    ['projects-bank', 'tile', 'home.door.bank', '/projects'],
  ],
  investor: [['projects-bank', 'wide', 'home.door.investor-bank', '/projects']],
};

test('M365-20: each persona × member / non-member reads its own doors under the film, the same for both states', async () => {
  for (const persona of FILM_DOOR_PERSONAS) {
    for (const state of ['member', 'visitor']) {
      const block = await home(undefined, tokenOf(`${persona}:${state}`));
      assert.deepEqual(shape(doors(block, persona)), EXPECTED[persona], `${persona}:${state}`);
    }
  }
  // A guest (no token) gets the same public block; the guest's own home carries no doors.
  const guest = await home();
  for (const persona of FILM_DOOR_PERSONAS) assert.deepEqual(shape(doors(guest, persona)), EXPECTED[persona], persona);
  assert.equal(guest.personas?.guest && 'filmDoors' in guest.personas.guest, false);
});

test('M365-20: the door titles come in the asking language', async () => {
  const ar = await home();
  const en = await home('en');
  assert.deepEqual(doors(ar, 'neutral')?.map((door) => door.title), ['شركاء النجاح', 'بنك المشاريع']);
  assert.deepEqual(doors(en, 'neutral')?.map((door) => door.title), ['Success Partners', 'Projects Bank']);
  assert.deepEqual(doors(ar, 'entrepreneur')?.map((door) => door.title), ['شركاء النجاح', 'انشر تطبيقك بدون رسوم']);
  assert.deepEqual(doors(en, 'investor')?.map((door) => door.title), ['Projects Bank']);
});

test('M365-20 / M365-21: the home payload carries no price, no payment link and no call to pay outside the store (hard rule 3)', async () => {
  for (const state of ['member', 'visitor']) {
    for (const persona of FILM_DOOR_PERSONAS) {
      const text = JSON.stringify(doors(await home(undefined, tokenOf(`${persona}:${state}`)), persona));
      assert.doesNotMatch(text, /paymob|accept\.paymob|ريال|SAR|https?:\/\//i, `${persona}:${state}`);
      assert.doesNotMatch(text, /مجان/u);
    }
  }
});

test('M365-20: the additive field leaves the stored block untouched and lets a stored filmDoors win', async () => {
  // No stored block in this app = the seed is served; either way nothing is written back.
  const stored = (await kv.get<HomeContent>(HOME_CONTENT_KEY)) ?? HOME_SEED;
  for (const persona of FILM_DOOR_PERSONAS) assert.equal(stored.personas?.[persona]?.filmDoors, undefined, persona);
  // Every field an older app reads is still there, unchanged.
  const block = await home();
  for (const persona of FILM_DOOR_PERSONAS) {
    const { filmDoors: _added, ...rest } = block.personas?.[persona] ?? {};
    void _added;
    assert.deepEqual(Object.keys(rest).sort(), Object.keys(stored.personas?.[persona] ?? {}).sort(), persona);
  }
  const own: HomeFilmDoor[] = [{ key: 'projects-bank', look: 'wide', title: 'X', route: '/projects', slot: null }];
  const edited = structuredClone(HOME_SEED) as HomeContent;
  edited.personas = { ...edited.personas, investor: { ...edited.personas?.investor, filmDoors: own } };
  await kv.set(HOME_CONTENT_KEY, edited);
  assert.deepEqual(doors(await home(), 'investor'), own);
  await kv.set(HOME_CONTENT_KEY, stored);
});

test('M365-20: three new dashboard photo slots with English twins, served only once filled', async () => {
  const slots = await imageSlots(kv);
  assert.deepEqual(
    // 2026-12-18: the rotating extras (`<slot>.2` …) are covered by doors.rotate.test.ts.
    slots.filter((slot) => slot.key.startsWith('home.door.') && !/\.\d+$/.test(slot.key)).map((slot) => [slot.key, slot.bilingual, slot.url, slot.urlEn]),
    DOOR_SLOTS.map((door) => [door.key, true, null, null]),
  );
  assert.deepEqual(Object.keys((await appImages(kv, 'ar')).images).filter((key) => key.startsWith('home.door.')), []);
  assert.ok(await saveImage(kv, 'home.door.bank', 'https://cdn.example.test/bank-ar.jpg'));
  assert.equal((await appImages(kv, 'ar')).images['home.door.bank'], 'https://cdn.example.test/bank-ar.jpg');
  assert.equal((await appImages(kv, 'en')).images['home.door.bank'], 'https://cdn.example.test/bank-ar.jpg', 'no English twin yet = the Arabic picture');
  assert.ok(await saveImage(kv, 'home.door.bank', 'https://cdn.example.test/bank-en.jpg', 'en'));
  assert.equal((await appImages(kv, 'en')).images['home.door.bank'], 'https://cdn.example.test/bank-en.jpg');
  assert.equal((await appImages(kv, 'ar')).images['home.door.bank'], 'https://cdn.example.test/bank-ar.jpg');
  // The M308 pair keeps its own prefix and count.
  assert.equal(slots.filter((slot) => slot.key.startsWith('home.tile.')).length, 2);
});
