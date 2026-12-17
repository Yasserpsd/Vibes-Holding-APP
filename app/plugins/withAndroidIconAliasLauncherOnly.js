// M365-15: what the Android manifest keeps of expo-alternate-app-icons. Option `aliases`:
//
// false (2.0.0): no alias at all — MainActivity stays the launcher entry exactly as in 1.5.0. Moving the launcher onto
//   an <activity-alias> in an update can make some launchers drop the home-screen icon of every member who upgrades,
//   so the Android gold icon waits for the owner (see docs/reviews/2026-12-17-m365/m365-native-shell.md). iOS is
//   unaffected (its alternate icon lives in the asset catalog).
//
// true: the plugin's aliases stay, but each keeps only its MAIN + LAUNCHER filter. The plugin copies EVERY
//   `android.intentFilters` entry (the M312 App Links filter, https://api.vibesholdingsa.com/go/…) onto each alias, while
//   MainActivity keeps it too: two components of one app answering one link can show a «open with Investors Club /
//   Investors Club» chooser. Each alias also names the app label, so the preview keeps «Investors Club (تجريبي)».
//
// Must run AFTER the alternate-icons plugin's manifest mod: it is listed BEFORE that plugin in app.config.ts, because
// a later-listed plugin's mod runs first (checked with `npx expo config --type introspect`).
const { withAndroidManifest } = require('@expo/config-plugins');

const MAIN = 'android.intent.action.MAIN';
const LAUNCHER = 'android.intent.category.LAUNCHER';
const isLauncher = (filter) =>
  (filter.action ?? []).some((a) => a?.$?.['android:name'] === MAIN) && (filter.category ?? []).some((c) => c?.$?.['android:name'] === LAUNCHER);
const targetsMain = (alias) => /(^|\.)MainActivity$/.test(alias?.$?.['android:targetActivity'] ?? '');

/** The rule on a parsed AndroidManifest.xml (`{ manifest: { application: [...] } }`); returns it. */
function applyAliasRule(androidManifest, aliases) {
  const application = androidManifest.manifest.application?.[0];
  if (!application) return androidManifest;
  if (!aliases) {
    application['activity-alias'] = (application['activity-alias'] ?? []).filter((alias) => !targetsMain(alias));
    if (!application['activity-alias'].length) delete application['activity-alias'];
    const main = (application.activity ?? []).find((activity) => /(^|\.)MainActivity$/.test(activity?.$?.['android:name'] ?? ''));
    if (main && !(main['intent-filter'] ?? []).some(isLauncher)) {
      main['intent-filter'] = [
        { action: [{ $: { 'android:name': MAIN } }], category: [{ $: { 'android:name': LAUNCHER } }] },
        ...(main['intent-filter'] ?? []),
      ];
    }
    return androidManifest;
  }
  for (const alias of application['activity-alias'] ?? []) {
    if (!targetsMain(alias)) continue;
    alias['intent-filter'] = (alias['intent-filter'] ?? []).filter(isLauncher);
    alias.$['android:label'] = '@string/app_name';
  }
  return androidManifest;
}

module.exports = function withAndroidIconAliasLauncherOnly(config, { aliases = false } = {}) {
  return withAndroidManifest(config, (mod) => {
    applyAliasRule(mod.modResults, aliases);
    return mod;
  });
};
module.exports.applyAliasRule = applyAliasRule;
