/**
 * Draws the app icon: a phone that is the agent, with a friendly face, and signals going out from its sides.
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

// The phone is 430 x 740, around the center of the picture.
const agent = (scale, { shell, face, camera, signal }) => `<g transform="translate(512 512) scale(${scale}) translate(-512 -512)" stroke-linecap="round" fill="none">
  <rect x="297" y="142" width="430" height="740" rx="124" fill="${shell}"/>
  <rect x="447" y="198" width="130" height="38" rx="19" fill="${camera}"/>
  <path d="M428 424V500M596 424V500" stroke="${face}" stroke-width="76"/>
  <path d="M428 630Q512 712 596 630" stroke="${face}" stroke-width="48"/>
  <path d="M212 412Q164 512 212 612M812 412Q860 512 812 612" stroke="${signal}" stroke-width="56"/>
</g>`;
const colors = { shell: white, face: ink, camera: violet, signal: amber };
const square = (color) => `<rect width="1024" height="1024" fill="${color}"/>`;
// Transparent around its round corners.
const tile = `<rect width="1024" height="1024" rx="230" fill="${violet}"/>`;
// A shape with holes for the face.
const silhouette = (scale) => `<mask id="cut">${agent(scale, { shell: '#fff', face: '#000', camera: '#000', signal: '#fff' })}</mask>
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

draw('icon.png', 1024, tile + agent(0.96, colors));
// iOS rounds the corners itself, and shows black where an icon is transparent. So this one fills the square.
draw('icon-ios.png', 1024, square(violet) + agent(0.96, colors));
// iOS puts its own dark background behind this one.
draw('icon-ios-dark.png', 1024, agent(0.96, { shell: lilac, face: ink, camera: ink, signal: amber }));
// iOS colors this one by its brightness.
draw('icon-ios-tinted.png', 1024, square('#000') + agent(0.96, { shell: '#fff', face: '#000', camera: '#000', signal: '#bbb' }));
// Android cuts a shape of its own out of these. Its center is always visible: 80% on the web, 61% in the app.
draw('icon-maskable.png', 512, square(violet) + agent(0.9, colors));
draw('android-icon-foreground.png', 1024, agent(0.7, colors));
// Android colors this one itself, so only its shape counts.
draw('android-icon-monochrome.png', 1024, silhouette(0.7));
// Tiny, so as large as possible.
draw('favicon.png', 96, tile + agent(1.2, colors));
rmSync(work, { recursive: true, force: true });
