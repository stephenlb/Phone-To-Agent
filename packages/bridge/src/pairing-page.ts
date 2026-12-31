/**
 * Pages in a browser on this computer. They show the pairing code: a coding agent can open it for the
 * user, without the code ending up in the agent's conversation, and so at its model provider.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { createServer } from 'node:http';
// @ts-expect-error The package has no types for its QR code generator.
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js';
import { isWindows } from './windows.ts';

/** Whether a page can be shown on this computer. On a Mac that also works from an SSH session. */
export function hasScreen(): boolean {
  if (process.platform === 'darwin') return statSync('/dev/console').uid === process.getuid!();
  return !process.env.SSH_CONNECTION && Boolean(isWindows || process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

export function openInBrowser(url: string): boolean {
  if (isWindows) return spawnSync('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' }).status === 0;
  return spawnSync(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore' }).status === 0;
}

export function qrSvg(text: string): string {
  const LOW_ERROR_CORRECTION = 1;
  const code = new QRCode(-1, LOW_ERROR_CORRECTION);
  code.addData(text);
  code.make();
  const size: number = code.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  const box = `-4 -4 ${size + 8} ${size + 8}`; // scanners need a margin
  return `<svg role="img" aria-label="Pairing code" viewBox="${box}" shape-rendering="crispEdges"><path fill="#fff" d="M-4-4h${size + 8}v${size + 8}h-${size + 8}z"/><path d="${path}"/></svg>`;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

const head = (title: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="referrer" content="no-referrer">
<title>${escape(title)}</title>
<style>
  :root { color-scheme: light dark; font: 17px/1.5 system-ui, sans-serif }
  body { max-width: 30rem; margin: 6vh auto; padding: 0 1.25rem; text-align: center }
  h1 { font-size: 1.6rem; line-height: 1.25 }
  svg { width: min(100%, 24rem); border-radius: 12px }
  textarea { width: 100%; box-sizing: border-box; font: 13px/1.4 ui-monospace, monospace }
  details { margin-top: 1.5rem; text-align: left }
  button { display: block; width: 100%; min-height: 3rem; margin: .75rem 0; font: inherit; cursor: pointer }
</style>`;

/** Asks the user a question on a page. Resolves with the index of the answer. */
export async function chooseInBrowser(question: string, options: string[], signal: AbortSignal): Promise<number> {
  const path = `/${randomBytes(16).toString('hex')}`;
  const buttons = options.map((option, index) => `<button name="choice" value="${index}">${escape(option)}</button>`).join('');
  const form = `${head(question)}<main><h1>${escape(question)}</h1><form method="post">${buttons}</form></main></html>`;
  const thanks = `${head('Phone to Agent')}<main><h1>Thank you</h1><p>A QR code to scan with your phone appears in a moment.</p></main></html>`;
  let answer = (_index: number) => {};
  const answered = new Promise<number>((resolve) => (answer = resolve));
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Frame-Options', 'DENY');
    if (request.url !== path) return void response.writeHead(404).end();
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (request.method !== 'POST') return void response.end(form);
    let body = '';
    request.on('data', (data) => (body += data));
    request.on('end', () => {
      const index = Number(new URLSearchParams(body).get('choice') ?? NaN);
      if (!options[index]) return void response.writeHead(400).end();
      response.end(thanks, () => answer(index));
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    if (!openInBrowser(`http://127.0.0.1:${port}${path}`)) throw new Error('Could not open the browser.');
    const aborted = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Signing in ended.')), { once: true }));
    return await Promise.race([answered, aborted]);
  } finally {
    server.close();
  }
}

const page = (link: string, code: string, computer: string, minutes: number) => `${head(`Pair a phone with ${computer}`)}
<main>
  <h1>Scan this with your phone's camera</h1>
  <div id="code">
    ${qrSvg(link)}
    <p>It opens the web app and pairs with ${escape(computer)}. If you have the app, scan it there instead.</p>
    <p>Keep it private: it gives access to your agents. It works once, for ${minutes} minutes.</p>
    <details><summary>Pair without a camera</summary>
      <p><a href="${escape(link)}" rel="noreferrer">Use this browser</a>, or paste this in the app:</p>
      <textarea readonly rows="6" aria-label="Pairing code">${escape(code)}</textarea>
    </details>
  </div>
  <p id="done" role="status"></p>
</main>
<script>
  const check = async () => {
    let text = '';
    try { text = await (await fetch(location.pathname + '/status')).text() } catch { text = 'This code is no longer valid. Ask for a new one.' }
    if (!text) return setTimeout(check, 1000)
    document.getElementById('code').remove()
    document.querySelector('h1').textContent = text
    document.getElementById('done').textContent = 'You can close this page.'
  }
  check()
</script></html>`;

export interface PairingPage {
  url: string;
  /** Shows the outcome, then closes. */
  finish: (message: string) => Promise<void>;
}

export async function servePairingPage(link: string, code: string, computer: string, minutes: number): Promise<PairingPage> {
  const path = `/${randomBytes(16).toString('hex')}`; // other users of this computer cannot guess it
  let outcome = '';
  let told = () => {};
  const isTold = new Promise<void>((resolve) => (told = resolve));
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Frame-Options', 'DENY');
    if (request.url === path) response.setHeader('Content-Type', 'text/html; charset=utf-8').end(page(link, code, computer, minutes));
    else if (request.url === `${path}/status`) response.end(outcome, () => outcome && told());
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}${path}`,
    finish: async (message) => {
      outcome = message;
      await Promise.race([isTold, new Promise((resolve) => setTimeout(resolve, 5000))]);
      server.close();
      server.closeAllConnections();
    },
  };
}

/** Starts `command` detached, and resolves with the first line it prints. */
export function startDetached(command: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const [program, ...args] = command as [string, ...string[]];
    const child = spawn(program, args, { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    child.on('error', reject);
    child.on('exit', () => reject(new Error('Could not show the pairing code.')));
    child.stdout.on('data', (data: Buffer) => {
      text += data;
      if (!text.includes('\n')) return;
      child.stdout.destroy();
      child.removeAllListeners('exit');
      child.unref();
      resolve(text.split('\n')[0]!);
    });
  });
}
