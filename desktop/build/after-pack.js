// Removes Electron's demo app, which is copied in with the Electron files (electronDist) but is
// never used: the fuses allow only this app's own app.asar to load.
const { rmSync } = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  rmSync(path.join(context.appOutDir, 'resources', 'default_app.asar'), { force: true });
};
