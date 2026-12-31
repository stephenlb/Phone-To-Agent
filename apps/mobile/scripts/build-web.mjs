/**
 * Builds the web app for GitHub Pages, together with the installer package:
 *   dist-web/                      the web app
 *   dist-web/install.sh            the installer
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
  "script-src 'self'",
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
const head = `<head>\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">`;
if (!html.includes('<head>')) throw new Error('Unexpected index.html');
writeFileSync(page, html.replace('<head>', head));
copyFileSync(page, join(out, '404.html')); // GitHub Pages serves this for the app's other addresses
writeFileSync(join(out, '.nojekyll'), ''); // or it leaves out the folder "_expo"
// Browser code from the Blocks SDK is part of the bundle; its license has to come with it.
copyFileSync(join(root, 'node_modules', '@blocks-network', 'sdk', 'LICENSE'), join(out, 'blocks-sdk-license.txt'));

// Computers get the built program only, without the tools that build it.
const bridge = join(root, 'packages', 'bridge');
run('npm', ['run', '--silent', 'prepare'], bridge);
const { devDependencies, scripts, ...published } = JSON.parse(readFileSync(join(bridge, 'package.json'), 'utf8'));
const staging = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
mkdirSync(join(staging, 'dist'));
copyFileSync(join(bridge, 'dist', 'cli.js'), join(staging, 'dist', 'cli.js'));
writeFileSync(join(staging, 'package.json'), JSON.stringify(published, null, 2));
run('npm', ['pack', '--pack-destination', out], staging);
const archive = readdirSync(out).find((name) => /^phone-to-agent-.*\.tgz$/.test(name));
renameSync(join(out, archive), join(out, 'phone-to-agent.tgz'));
copyFileSync(join(bridge, 'scripts', 'install.sh'), join(out, 'install.sh'));
console.log(`\nDone: ${out}`);
