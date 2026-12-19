// Makes every icon of the web app and the desktop app from the official logo, client/public/te-logo.jpg
// (gold circle with "TE" and an arrow, on a white square), using Electron itself, so no image tool has
// to be installed. Run from desktop/: npm run icon
//
// The logo is cut out along its circle, so the corners are transparent: it then sits cleanly on the
// dark-green sidebar, on the login screen and on a dark taskbar. Small sizes are made by halving the
// picture step by step, which keeps the letters sharper than one big jump down.
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = path.join(ROOT, 'client', 'public', 'te-logo.jpg');
const WEB = path.join(ROOT, 'client', 'public');
const DESKTOP = path.join(__dirname, '..');
// The gold circle inside the 640 x 640 source, measured on the image (edges at x 82-576, y 69-562).
const CIRCLE = { x: 329, y: 315.5, r: 247 };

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

// Runs inside the hidden window. size: output size; pad: share of the size left empty around the circle;
// bg: a background colour for icons that must be square and opaque (Apple, "maskable" Android icons).
const PAGE = `
window.drawLogo = (src, circle, size, pad, bg) => new Promise((ok, no) => {
  const img = new Image();
  img.onload = () => {
    // 1. Cut the circle out at full resolution, with a soft (anti-aliased) edge.
    const d = Math.ceil(circle.r * 2), cut = document.createElement('canvas');
    cut.width = cut.height = d;
    const g = cut.getContext('2d');
    g.beginPath(); g.arc(d / 2, d / 2, circle.r, 0, Math.PI * 2); g.closePath(); g.clip();
    g.drawImage(img, circle.x - circle.r, circle.y - circle.r, d, d, 0, 0, d, d);
    // The logo is only gold (196,147,44) and white. Put every pixel back on the line between the two:
    // this removes the JPEG's speckles (cleaner at small sizes, far smaller PNG files) and keeps soft edges.
    const px = g.getImageData(0, 0, d, d), p = px.data, GOLD = [196, 147, 44];
    for (let i = 0; i < p.length; i += 4) {
      const t = Math.min(1, Math.max(0, (p[i + 2] - GOLD[2]) / (255 - GOLD[2])));
      for (let k = 0; k < 3; k++) p[i + k] = Math.round(GOLD[k] + (255 - GOLD[k]) * t);
    }
    g.putImageData(px, 0, 0);
    // 2. Halve step by step down to just above the wanted size.
    const inner = Math.round(size * (1 - 2 * pad));
    let cur = cut;
    while (cur.width / 2 >= inner) {
      const n = document.createElement('canvas'); n.width = n.height = Math.round(cur.width / 2);
      const h = n.getContext('2d'); h.imageSmoothingQuality = 'high'; h.drawImage(cur, 0, 0, n.width, n.height); cur = n;
    }
    // 3. Final size, centred, on the background if any.
    const out = document.createElement('canvas'); out.width = out.height = size;
    const o = out.getContext('2d');
    if (bg) { o.fillStyle = bg; o.fillRect(0, 0, size, size); }
    o.imageSmoothingQuality = 'high';
    const at = (size - inner) / 2;
    o.drawImage(cur, at, at, inner, inner);
    // 4. Few colours = small file: 32 steps from gold to white and 32 steps of edge transparency.
    //    Invisible at these sizes, and the PNG is many times smaller (it loads fast on a slow line).
    const fx = o.getImageData(0, 0, size, size), f = fx.data, G = [196, 147, 44];
    for (let i = 0; i < f.length; i += 4) {
      const t = Math.round(Math.min(1, Math.max(0, (f[i + 2] - G[2]) / (255 - G[2]))) * 31) / 31;
      for (let k = 0; k < 3; k++) f[i + k] = Math.round(G[k] + (255 - G[k]) * t);
      f[i + 3] = f[i + 3] > 250 ? 255 : f[i + 3] < 5 ? 0 : Math.round(f[i + 3] / 255 * 31) / 31 * 255;
    }
    o.putImageData(fx, 0, 0);
    ok(out.toDataURL('image/png').split(',')[1]);
  };
  img.onerror = () => no(new Error('The logo could not be read'));
  img.src = src;
});
undefined;`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
  await win.webContents.executeJavaScript(PAGE);
  const src = 'data:image/jpeg;base64,' + readFileSync(SOURCE).toString('base64');
  const draw = (size, pad = 0, bg = null) =>
    win.webContents.executeJavaScript(`drawLogo(${JSON.stringify(src)}, ${JSON.stringify(CIRCLE)}, ${size}, ${pad}, ${JSON.stringify(bg)})`)
      .then(b64 => Buffer.from(b64, 'base64'));
  const write = (file, data) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, data); };

  // Web app (client/public): browser tab, phone home screen, installed web app.
  const fav = [];
  for (const size of [16, 32, 48]) fav.push({ size, data: await draw(size) });
  write(path.join(WEB, 'favicon.ico'), ico(fav));
  write(path.join(WEB, 'icon-16.png'), fav[0].data);
  write(path.join(WEB, 'icon-32.png'), fav[1].data);
  write(path.join(WEB, 'icon-96.png'), await draw(96));               // sidebar and login mark (sharp on 2x screens)
  write(path.join(WEB, 'apple-touch-icon.png'), await draw(180, 0.08, '#ffffff'));
  write(path.join(WEB, 'icon-192.png'), await draw(192));
  write(path.join(WEB, 'icon-512.png'), await draw(512));
  write(path.join(WEB, 'icon-maskable-512.png'), await draw(512, 0.12, '#ffffff'));

  // Desktop app: installer and taskbar (.ico, 16-256), window and offline screen (PNG).
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const pngs = [];
  for (const size of sizes) pngs.push({ size, data: await draw(size) });
  write(path.join(DESKTOP, 'build', 'icon.ico'), ico(pngs));
  write(path.join(DESKTOP, 'build', 'icon.png'), await draw(512));
  write(path.join(DESKTOP, 'src', 'assets', 'icon.png'), await draw(256));
  console.log('Wrote the web icons in client/public and build/icon.ico, build/icon.png, src/assets/icon.png');
  app.exit(0);
}).catch(e => { console.error("FAILED:", e && e.message || e); app.exit(1); });
