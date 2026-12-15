// Draws the application icon (build/icon.ico for Windows, src/assets/icon.png for the window and the
// offline screen) from the SVG below, using Electron itself, so no image tool has to be installed.
// Run from desktop/: npm run icon
const { app, BrowserWindow } = require('electron');
const { writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');

// Brand green from client/src/styles.css (--brand #0b6b4f), with a white fingerprint.
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="1024" height="1024">
  <rect x="8" y="8" width="240" height="240" rx="56" fill="#0b6b4f"/>
  <g fill="none" stroke="#fff" stroke-width="13" stroke-linecap="round">
    <path d="M56 150c4-58 40-86 72-86s68 28 72 86"/>
    <path d="M88 196c-8-18-12-36-10-54a50 50 0 0 1 100 0c2 16 0 32-6 48"/>
    <path d="M110 204c-6-20-8-40-6-60a24 24 0 0 1 48 0c1 20-2 38-8 54"/>
    <path d="M128 140c1 26-2 48-8 66"/>
  </g>
</svg>`;

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...pngs.map(p => p.data)]);
}

app.whenReady().then(async () => {
  // Each size is drawn separately from the SVG on a canvas, so small sizes stay sharp.
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
  const draw = size => win.webContents.executeJavaScript(`new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
      c.getContext('2d').drawImage(img, 0, 0, ${size}, ${size}); ok(c.toDataURL('image/png').split(',')[1]); };
    img.onerror = () => no(new Error('svg'));
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(SVG).toString('base64'))};
  })`).then(b64 => Buffer.from(b64, 'base64'));
  const pngs = [];
  for (const size of SIZES) pngs.push({ size, data: await draw(size) });
  const here = __dirname;
  writeFileSync(path.join(here, 'icon.ico'), ico(pngs));
  writeFileSync(path.join(here, 'icon.png'), await draw(512));
  mkdirSync(path.join(here, '..', 'src', 'assets'), { recursive: true });
  writeFileSync(path.join(here, '..', 'src', 'assets', 'icon.png'), await draw(256));
  console.log('Wrote build/icon.ico, build/icon.png and src/assets/icon.png');
  app.exit(0);
});
