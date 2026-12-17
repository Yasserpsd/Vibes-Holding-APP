// M365-5: the Android pictures of the app-icon quick actions (mipmap `qa_projects`, `qa_advisor`, `qa_card`, adaptive:
// a gold glyph from scripts/native-icons.mjs on the brand black). iOS needs nothing here: its actions use SF Symbols.
//
// Why not `['expo-quick-actions', { androidIcons }]`: that plugin's entry validates its options with schema-utils, whose
// ajv-keywords@5 npm hoists next to the project's ajv@6 — `require('ajv/dist/compile/codegen')` then fails and the
// whole config (and an EAS build, which runs `npm ci` on the same lock) stops. The icon writer behind it has no such
// dependency, so it is called directly. The quick actions themselves need no plugin (they are published at run time).
const path = require('path');

const pkgDir = path.dirname(require.resolve('expo-quick-actions/package.json'));
const { withAndroidAppIcon } = require(path.join(pkgDir, 'plugin', 'build', 'withAndroidAppIcon.js'));

module.exports = function withQuickActionIcons(config, { icons = {} } = {}) {
  for (const [name, src] of Object.entries(icons)) config = withAndroidAppIcon(config, { name, src });
  return config;
};
