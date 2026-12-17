// M365-5 / M365-15 / M365-a. Run inside app/: node --test scripts/m365-native-shell.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';

// The app's sources import each other without an extension (Metro resolves them); Node needs the `.ts`.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});
const { goldIconAllowed, QUICK_ACTIONS, quickActionTarget, versionAtLeast } = await import('../src/lib/nativeShellRules.ts');

const require = createRequire(import.meta.url);
const { applyAliasRule } = require('../plugins/withAndroidIconAliasLauncherOnly.js');

const member = (status, kind) => ({ membership: { status, kind, daysLeft: null, endDate: null, aiDailyLimit: 0, aiDailyLeft: null } });

test('M365-5 every quick action opens its screen through the /go reader', () => {
  assert.deepEqual(
    QUICK_ACTIONS.map((action) => quickActionTarget({ params: { route: action.route } })),
    ['/projects', '/advisor', '/card'],
  );
  assert.equal(quickActionTarget({ params: { route: 'checkout' } }), null);
  assert.equal(quickActionTarget({ params: { href: '/card' } }), null);
  assert.equal(quickActionTarget(null), null);
});

test('M365-5 the titles reuse existing string keys (Arabic + English)', () => {
  const ar = JSON.parse(readFileSync(new URL('../src/i18n/strings/ar.json', import.meta.url), 'utf8'));
  const en = JSON.parse(readFileSync(new URL('../src/i18n/strings/en.json', import.meta.url), 'utf8'));
  assert.deepEqual(QUICK_ACTIONS.map((action) => ar[action.title]), ['بنك المشاريع', 'المستشار', 'بطاقة العضوية']);
  for (const action of QUICK_ACTIONS) assert.ok(en[action.title], action.title);
  for (const key of Object.keys(ar).filter((k) => k.startsWith('appIcon.'))) assert.ok(en[key], key);
  for (const action of QUICK_ACTIONS) assert.ok(statSync(new URL(`../assets/images/quick-actions/${action.android}.png`, import.meta.url)).size > 0);
});

test('M365-15 only an active annual membership earns the gold icon', () => {
  assert.equal(goldIconAllowed('signedIn', member('active', 'annual')), true);
  assert.equal(goldIconAllowed('signedIn', member('expired', 'annual')), false);
  assert.equal(goldIconAllowed('signedIn', member('active', 'honorary')), false);
  assert.equal(goldIconAllowed('signedIn', member('active', 'partner')), false);
  assert.equal(goldIconAllowed('signedIn', member('active', undefined)), false);
  assert.equal(goldIconAllowed('guest', member('active', 'annual')), false);
  assert.equal(goldIconAllowed('signedIn', null), false);
});

test('M365-15 binary version gate', () => {
  assert.equal(versionAtLeast('2.0.0', '2.0.0'), true);
  assert.equal(versionAtLeast('2.0.1', '2.0.0'), true);
  assert.equal(versionAtLeast('1.5.0', '2.0.0'), false);
  assert.equal(versionAtLeast(null, '2.0.0'), false);
});

const manifest = () => ({
  manifest: {
    application: [
      {
        activity: [
          {
            $: { 'android:name': '.MainActivity' },
            'intent-filter': [{ action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }], data: [{ $: { 'android:scheme': 'https' } }] }],
          },
        ],
        'activity-alias': ['Default', 'Gold'].map((name) => ({
          $: { 'android:name': `.MainActivity${name}`, 'android:targetActivity': '.MainActivity' },
          'intent-filter': [
            { action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] },
            { action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }], data: [{ $: { 'android:scheme': 'https' } }] },
          ],
        })),
      },
    ],
  },
});

test('M365-15 switch off: no alias, MainActivity is the launcher again (as in 1.5.0)', () => {
  const app = applyAliasRule(manifest(), false).manifest.application[0];
  assert.equal(app['activity-alias'], undefined);
  const filters = app.activity[0]['intent-filter'];
  assert.equal(filters.length, 2);
  assert.equal(filters[0].action[0].$['android:name'], 'android.intent.action.MAIN');
  assert.equal(filters[0].category[0].$['android:name'], 'android.intent.category.LAUNCHER');
});

test('M365-15 switch on: aliases keep only their launcher filter and the app label', () => {
  const app = applyAliasRule(manifest(), true).manifest.application[0];
  for (const alias of app['activity-alias']) {
    assert.equal(alias['intent-filter'].length, 1);
    assert.equal(alias.$['android:label'], '@string/app_name');
  }
  assert.equal(app.activity[0]['intent-filter'].length, 1);
});

test('M365-a version 2.0.0 leads the OTA runtimes, with the live 1.5.0 right after', () => {
  const config = readFileSync(new URL('../app.config.ts', import.meta.url), 'utf8');
  assert.match(config, /const APP_VERSION = '2\.0\.0';/);
  const runtimes = JSON.parse(readFileSync(new URL('../ota-runtimes.json', import.meta.url), 'utf8'));
  assert.deepEqual(runtimes.production.slice(0, 3), ['2.0.0', '1.5.0', '1.4.0']);
});
