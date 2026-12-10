// Privacy (owner, 2026-12-08: «الخصوصية عندنا مهمة جدا»): the app's card in Android's recent-apps list shows no
// picture of the last screen. `setRecentsScreenshotEnabled(false)` exists from Android 13 (API 33) and, unlike
// FLAG_SECURE, leaves screenshots alone — those are blocked only on the sensitive screens (lib/screenShield.ts).
// Older Android: only the sensitive screens are blank in recents. Native: takes effect from the 1.5.0 build.
const { withMainActivity } = require('@expo/config-plugins');

const MARK = 'setRecentsScreenshotEnabled(false)';

module.exports = function withAndroidRecentsCover(config) {
  return withMainActivity(config, (mod) => {
    let source = mod.modResults.contents;
    if (source.includes(MARK)) return mod;
    const call = /^([ \t]*)super\.onCreate\([^)]*\);?[ \t]*$/m;
    const found = source.match(call);
    if (!found) throw new Error('withAndroidRecentsCover: super.onCreate not found in MainActivity');
    const end = mod.modResults.language === 'java' ? ';' : '';
    source = source.replace(call, (line, indent) => `${line}\n${indent}if (android.os.Build.VERSION.SDK_INT >= 33) ${MARK}${end}`);
    mod.modResults.contents = source;
    return mod;
  });
};
