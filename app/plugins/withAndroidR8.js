// M240: Google Play flags the bundle «DEX code optimization is below our threshold — Obfuscation (2%)»
// and wants every category at 25% or more by February 2027. The Expo template already wires R8
// (`minifyEnabled enableMinifyInReleaseBuilds` in android/app/build.gradle) behind this gradle property,
// so turning it on is the whole fix.
//
// M328 (2026-12-02): Play's «Improve your app's memory and performance with R8 optimization» card on
// release 1.4.0 counts three things: «Optimization isn't enabled» (the release build named the
// non-optimizing default file `proguard-android.txt`), «Resource shrinking isn't enabled», and the
// Android Gradle plugin below 9 (that one comes with the Expo SDK). So this plugin now also
//   1. turns on resource shrinking (`android.enableShrinkResourcesInReleaseBuilds`), which the template
//      reads next to the minify flag, and
//   2. points the release build at `proguard-android-optimize.txt` when the template of the SDK in use
//      still names the old file (SDK 58's template already does; the replace is then a no-op).
// M240 left shrinking off for fear of assets loaded by name. Tried as a RELEASE build on the emulator
// before the store build: every bundled picture, font and icon showed and logcat had no missing resource
// (see the M328 entry in docs/PROJECT_BRIEF.md). If one ever goes missing, add a res/raw/keep.xml.
const { withGradleProperties, withAppBuildGradle } = require('@expo/config-plugins');

const PROPERTIES = {
  'android.enableMinifyInReleaseBuilds': 'true',
  'android.enableShrinkResourcesInReleaseBuilds': 'true',
};

const OLD_PROGUARD_DEFAULT = /getDefaultProguardFile\((['"])proguard-android\.txt\1\)/g;

module.exports = function withAndroidR8(config) {
  config = withGradleProperties(config, (mod) => {
    for (const [key, value] of Object.entries(PROPERTIES)) {
      const existing = mod.modResults.find((item) => item.type === 'property' && item.key === key);
      if (existing) existing.value = value;
      else mod.modResults.push({ type: 'property', key, value });
    }
    return mod;
  });
  return withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = mod.modResults.contents.replace(
      OLD_PROGUARD_DEFAULT,
      'getDefaultProguardFile("proguard-android-optimize.txt")',
    );
    return mod;
  });
};
