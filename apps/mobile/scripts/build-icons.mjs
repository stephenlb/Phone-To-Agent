/**
 * Draws the app icon: a phone that is also a speech bubble, with a terminal prompt as its face.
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
const violet = ['#7448e0', '#8a63ea', '#a587f7']; // the first is also in app.json
const shell = '#ffffff';
const glass = '#121117';
const prompt = '#ffbf6e';

// The phone is 440 x 660. Its bottom left corner is the tail of a speech bubble.
const body = 'M402 182H622A110 110 0 0 1 732 292V732A110 110 0 0 1 622 842H420C380 880 322 900 262 892C288 864 292 828 292 790V292A110 110 0 0 1 402 182Z';
const face = (color, width) =>
  `<path d="M412 424L500 512L412 600M542 600H616" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const place = (scale, inner) => `<g transform="translate(512 512) scale(${scale}) rotate(8) translate(-502 -528)">${inner}</g>`;

const plain = `<rect width="1024" height="1024" fill="${violet[0]}"/>`;
// Rings like a signal that goes out from the phone.
const background = (scale) =>
  `${plain}<circle cx="512" cy="512" r="${470 * scale}" fill="${violet[1]}"/><circle cx="512" cy="512" r="${330 * scale}" fill="${violet[2]}"/>`;
const phone = (scale) => place(scale, `
  <path d="${body}" fill="${shell}"/>
  <rect x="330" y="220" width="364" height="584" rx="74" fill="${glass}"/>
  <rect x="462" y="258" width="100" height="24" rx="12" fill="${shell}" opacity=".22"/>
  ${face(prompt, 58)}`);
// Android colors this one itself, so only its shape counts.
const silhouette = (scale) => `<mask id="cut"><path d="${body}" fill="#fff"/>${face('#000', 60)}</mask>
  ${place(scale, `<path d="${body}" fill="#fff" mask="url(#cut)"/>`)}`;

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

draw('icon.png', 1024, background(1) + phone(1.02));
// Android cuts a shape of its own out of these. Its center is always visible: 80% on the web, 61% in the app.
draw('icon-maskable.png', 512, background(0.84) + phone(0.86));
draw('android-icon-background.png', 1024, background(0.62));
draw('android-icon-foreground.png', 1024, phone(0.68));
draw('android-icon-monochrome.png', 1024, silhouette(0.68));
// Tiny, so without the rings, and with the phone as large as possible.
draw('favicon.png', 96, `<rect width="1024" height="1024" rx="230" fill="${violet[0]}"/>${phone(1.2)}`);
rmSync(work, { recursive: true, force: true });
