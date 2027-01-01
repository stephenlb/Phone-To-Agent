/**
 * Draws the app icon: a phone that is the agent. It leans and winks: one eye is a terminal prompt.
 * One signal goes out from its corner. docs/images/hero.svg has a copy of the drawing.
 * Flat colors only. Writes the PNG files in assets/.
 * Needs Google Chrome; set CHROME if it is not in the usual place on a Mac.
 *   node scripts/build-icons.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const assets = join(import.meta.dirname, '..', 'assets');
// The colors of blocks.ai, as in src/lib/theme.ts.
const violet = '#7448e0'; // also in app.json
const lilac = '#a587f7';
const white = '#ffffff';
const ink = '#121117';
const amber = '#ffbf6e';

// The phone is 500 x 760. The signal is an arc around the center of its top right corner.
// At scale 1, all of it is less than 500 from the center of the picture.
const agent = (scale, { shell, face, signal }) => `<g transform="translate(512 512) scale(${scale}) translate(-32 24) rotate(10) translate(-512 -512)" stroke-linecap="round" stroke-linejoin="round" fill="none">
  <rect x="262" y="132" width="500" height="760" rx="150" fill="${shell}"/>
  <path d="M380 388L470 462L380 536" stroke="${face}" stroke-width="72"/>
  <path d="M632 406V518" stroke="${face}" stroke-width="88"/>
  <path d="M412 660Q512 754 612 660" stroke="${face}" stroke-width="64"/>
  <path d="M677 41A250 250 0 0 1 853 217" stroke="${signal}" stroke-width="64"/>
</g>`;
const colors = { shell: white, face: ink, signal: amber };
const square = (color) => `<rect width="1024" height="1024" fill="${color}"/>`;
// Transparent around its round corners.
const tile = `<rect width="1024" height="1024" rx="230" fill="${violet}"/>`;
// A shape with holes for the face.
const silhouette = (scale) => `<mask id="cut">${agent(scale, { shell: '#fff', face: '#000', signal: '#fff' })}</mask>
  <rect width="1024" height="1024" fill="#fff" mask="url(#cut)"/>`;

const work = mkdtempSync(join(tmpdir(), 'icons-'));
function draw(name, size, inner) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">${inner}</svg>`;
  const page = join(work, 'icon.html');
  writeFileSync(page, `<body><script>
    const image = new Image();
    image.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
    image.decode().then(() => {
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} });
      canvas.getContext('2d').drawImage(image, 0, 0);
      document.body.textContent = canvas.toDataURL();
    });
  </script>`);
  const { stdout, error } = spawnSync(chrome, [
    '--headless', '--disable-gpu', '--force-color-profile=srgb', `--user-data-dir=${join(work, 'profile')}`,
    '--virtual-time-budget=2000', '--dump-dom', `file://${page}`,
  ], { encoding: 'utf8', maxBuffer: 1e8 });
  const png = /data:image\/png;base64,([\w+/=]+)/.exec(stdout ?? '')?.[1];
  if (!png) throw error ?? new Error(`Could not draw ${name}`);
  writeFileSync(join(assets, name), Buffer.from(png, 'base64'));
}

draw('icon.png', 1024, tile + agent(0.98, colors));
// iOS rounds the corners itself, and shows black where an icon is transparent. So this one fills the square.
draw('icon-ios.png', 1024, square(violet) + agent(0.98, colors));
// iOS puts its own dark background behind this one.
draw('icon-ios-dark.png', 1024, agent(0.98, { shell: lilac, face: ink, signal: amber }));
// iOS colors this one by its brightness.
draw('icon-ios-tinted.png', 1024, square('#000') + agent(0.98, { shell: '#fff', face: '#000', signal: '#bbb' }));
// Android cuts a shape of its own out of these. Its center is always visible: 80% on the web, 61% in the app.
draw('icon-maskable.png', 512, square(violet) + agent(0.82, colors));
draw('android-icon-foreground.png', 1024, agent(0.62, colors));
// Android colors this one itself, so only its shape counts.
draw('android-icon-monochrome.png', 1024, silhouette(0.62));
// Tiny, so as large as possible.
draw('favicon.png', 96, tile + agent(1.08, colors));
rmSync(work, { recursive: true, force: true });
