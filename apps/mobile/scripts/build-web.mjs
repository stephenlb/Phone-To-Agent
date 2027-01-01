/**
 * Builds the web app for GitHub Pages, together with the installer package:
 *   dist-web/                      the web app
 *   dist-web/install.sh, .ps1      the installers
 *   dist-web/phone-to-agent.tgz    what it installs
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = join(import.meta.dirname, '..');
const root = join(app, '..', '..');
const out = join(root, 'dist-web');

function run(command, args, cwd) {
  const { status } = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}

run('npx', ['expo', 'export', '--platform', 'web', '--output-dir', out, '--clear'], app);

// The page holds keys, so it may only run its own code and only talk to Blocks (which uses PubNub).
const policy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'", // WebAssembly, for the QR code scanner; not eval()
  "manifest-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob: mediastream:",
  "connect-src 'self' https://app.blocks.ai https://config.blocks.ai https://ps.pndsn.com https://*.pndsn.com",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const page = join(out, 'index.html');
const html = readFileSync(page, 'utf8');
const { expo } = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8'));
const base = `${expo.experiments.baseUrl}/`;
// The same as "background" in src/lib/theme.ts. Android also colors its bar at the top with it.
const light = '#f6f6f8';
const dark = '#0d0c11';
const head = `<head>
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)">
<style>html, body { background: ${light} } @media (prefers-color-scheme: dark) { html, body { background: ${dark} } }</style>
<link rel="manifest" href="${base}manifest.json">
<script src="${base}manifest-theme.js"></script>
<link rel="apple-touch-icon" href="${base}icon-ios.png">`;
if (!html.includes('<head>')) throw new Error('Unexpected index.html');
writeFileSync(page, html.replace('<head>', head));
copyFileSync(page, join(out, '404.html')); // GitHub Pages serves this for the app's other addresses
writeFileSync(join(out, '.nojekyll'), ''); // or it leaves out the folder "_expo"
// Lets phones put it on the home screen, where it opens like an app.
// Android colors the bar at the bottom with the theme color in here, and ignores the one in the page. A manifest
// has one color only, so there is one manifest for each theme. They share the id, which makes them the same app.
const manifest = (color) => ({
  id: base,
  name: expo.name,
  short_name: 'Agents',
  start_url: base,
  scope: base,
  display: 'standalone',
  background_color: color,
  theme_color: color,
  icons: [
    { src: `${base}icon.png`, sizes: '1024x1024', type: 'image/png' },
    { src: `${base}icon-maskable.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest(light), null, 2));
writeFileSync(join(out, 'manifest-dark.json'), JSON.stringify(manifest(dark), null, 2));
// A file, because the policy above forbids inline code. It runs before the browser reads the manifest.
writeFileSync(
  join(out, 'manifest-theme.js'),
  `if (matchMedia('(prefers-color-scheme: dark)').matches) document.querySelector('link[rel="manifest"]').href = '${base}manifest-dark.json';\n`,
);
for (const name of ['icon.png', 'icon-ios.png', 'icon-maskable.png']) copyFileSync(join(app, 'assets', name), join(out, name));
// For browsers that cannot scan QR codes themselves, such as Safari. See src/lib/scanner.web.ts.
copyFileSync(join(root, 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm'), join(out, 'zxing_reader.wasm'));
// Browser code from the Blocks SDK is part of the bundle; its license has to come with it.
copyFileSync(join(root, 'node_modules', '@blocks-network', 'sdk', 'LICENSE'), join(out, 'blocks-sdk-license.txt'));

// Computers get the built program only, without the tools that build it.
const bridge = join(root, 'packages', 'bridge');
run('npm', ['run', '--silent', 'prepare'], bridge);
const { devDependencies, scripts, ...published } = JSON.parse(readFileSync(join(bridge, 'package.json'), 'utf8'));
const staging = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
mkdirSync(join(staging, 'dist'));
for (const name of ['cli.js', 'SKILL.md', 'ScreenHelper.swift']) copyFileSync(join(bridge, 'dist', name), join(staging, 'dist', name));
writeFileSync(join(staging, 'package.json'), JSON.stringify(published, null, 2));
run('npm', ['pack', '--pack-destination', out], staging);
const archive = readdirSync(out).find((name) => /^phone-to-agent-.*\.tgz$/.test(name));
renameSync(join(out, archive), join(out, 'phone-to-agent.tgz'));
for (const name of ['install.sh', 'install.ps1']) copyFileSync(join(bridge, 'scripts', name), join(out, name));
console.log(`\nDone: ${out}`);
