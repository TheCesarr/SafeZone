/**
 * set-build.cjs
 * Sets the build type before electron-builder runs.
 * Usage: node set-build.cjs client   OR   node set-build.cjs admin
 */
const fs = require('fs');
const path = require('path');

const type = process.argv[2] || 'client';

if (type !== 'client' && type !== 'admin') {
  console.error('Usage: node set-build.cjs [client|admin]');
  process.exit(1);
}

// Only the build type is written here. No secrets: everything in this file ends up
// inside the packaged app, which is published publicly on GitHub Releases.
const content = `module.exports = {\n  type: '${type}'\n};\n`;

const targetPath = path.join(__dirname, 'electron/build_config.cjs');
fs.writeFileSync(targetPath, content);
console.log(`[Build Setup] Configured for: ${type}`);
