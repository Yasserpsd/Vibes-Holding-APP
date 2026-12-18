// M366 (2.0.1) added the camera permission for «التقط صورة». Android reads `android.permission.CAMERA` as a REQUIRED
// `android.hardware.camera` feature unless the manifest says otherwise, so Google Play dropped every device that
// reports no camera (2.0.1 review page, 2026-12-18: 69 phones, 312 tablets, 67 desktops, all cars). The camera is
// only one of three ways to set a picture (the other two need none), so it is declared as not required.
// Native: takes effect from the first Android build after 2.0.1 (32).
const { withAndroidManifest } = require('@expo/config-plugins');

const FEATURES = ['android.hardware.camera', 'android.hardware.camera.autofocus'];

module.exports = function withAndroidCameraOptional(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const features = (manifest['uses-feature'] ?? []).filter((item) => !FEATURES.includes(item?.$?.['android:name']));
    for (const name of FEATURES) features.push({ $: { 'android:name': name, 'android:required': 'false' } });
    manifest['uses-feature'] = features;
    return mod;
  });
};
