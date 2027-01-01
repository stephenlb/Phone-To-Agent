/** Takes a picture of this computer's screen, small enough for the phone. */
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInstalled } from './agents/detect.ts';
import { jpegSize } from './jpeg.ts';
import { askHelper, buildHelper, isHelperSupported } from './screen-helper.ts';
import { isWindows } from './windows.ts';

export interface Screenshot {
  /** A JPEG, as base64. */
  image: string;
  width: number;
  height: number;
  /** Which display this is, from 0. */
  display: number;
  /** How many displays there are to choose from. */
  displays: number;
}

/** It travels in chunks of 8 KB, and Blocks delivers only about 100 of them reliably. */
export const MAX_IMAGE_BYTES = 300 * 1024;
/** Longest side in pixels, and JPEG quality. The first that fits is used. */
const SIZES = [[1920, 60], [1600, 50], [1280, 45], [1024, 35], [800, 25]] as const;
const TIMEOUT_MS = 20_000;

function run(command: string, args: string[], signal: AbortSignal, env = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { signal, env, timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(signal.aborted ? error : new Error(stderr.trim().split('\n')[0] || error.message));
      else resolve(stdout.trim());
    });
  });
}

/**
 * The pictures are as private as the screen, so they are in a folder of this user only, and deleted right away.
 * `home` is where the app for the Mac is kept.
 */
export async function takeScreenshot(display: number, signal: AbortSignal, home: string): Promise<Screenshot> {
  if (process.platform === 'darwin') return takeOnMac(display, signal, home);
  const dir = mkdtempSync(join(tmpdir(), 'phone-to-agent-'));
  try {
    const capture = isWindows ? captureOnWindows : captureOnLinux;
    const { shrink, ...shown } = await capture(dir, display, signal);
    const file = join(dir, 'small.jpg');
    for (const [side, quality] of SIZES) {
      await shrink(file, side, quality);
      if (statSync(file).size > MAX_IMAGE_BYTES) continue;
      const image = readFileSync(file);
      return { image: image.toString('base64'), ...jpegSize(image), ...shown };
    }
    throw new Error('The picture of the screen is too large to send.');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether there is a screen, and a way to take a picture of it. The user may still have to allow it. */
export function canTakeScreenshot(): boolean {
  if (isWindows) return true;
  if (process.platform === 'darwin') return isHelperSupported();
  const env = screenEnvironment();
  return env !== undefined && linuxCapture(env) !== undefined && linuxShrink() !== undefined;
}

interface Capture {
  display: number;
  displays: number;
  /** Writes it to `file` as a JPEG. Never makes it larger. */
  shrink: (file: string, side: number, quality: number) => Promise<unknown>;
}

// ------------------------------------------------------------------- macOS

const HELPER_ERRORS: Record<string, string> = {
  'not-allowed': 'macOS does not allow this yet. Run this on the computer, once: ~/.phone-to-agent/bin/phone-to-agent allow-screen',
  'not-the-service': 'This works only while Phone to Agent runs in the background. On the computer, run: ~/.phone-to-agent/bin/phone-to-agent start',
};

async function takeOnMac(display: number, signal: AbortSignal, dir: string): Promise<Screenshot> {
  const reply = await askHelper(await buildHelper(dir), ['capture', String(display)], signal);
  if ('image' in reply) return { ...reply, ...jpegSize(Buffer.from(reply.image, 'base64')) };
  throw new Error(('error' in reply && HELPER_ERRORS[reply.error]) || 'The computer could not take a picture of its screen.');
}

// ----------------------------------------------------------------- Windows

async function captureOnWindows(dir: string, display: number, signal: AbortSignal): Promise<Capture> {
  const source = join(dir, 'screen.png');
  const powershell = (script: string, values: Record<string, string>) => {
    const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64');
    // Paths go through the environment, so that none is read as code.
    return run('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], signal, { ...process.env, ...values });
  };
  const output = await powershell(
    `Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    Add-Type -Name Dpi -Namespace P2A -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
    [void][P2A.Dpi]::SetProcessDPIAware()
    $screens = @([System.Windows.Forms.Screen]::AllScreens | Sort-Object { -not $_.Primary })
    $index = [int]$env:P2A_DISPLAY
    if ($index -ge $screens.Count) { $index = 0 }
    $bounds = $screens[$index].Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    [System.Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save($env:P2A_FILE, [System.Drawing.Imaging.ImageFormat]::Png)
    "$index $($screens.Count)"`,
    { P2A_DISPLAY: String(display), P2A_FILE: source },
  ).catch((error: Error) => {
    if (signal.aborted) throw error;
    throw new Error('Windows could not take a picture of the screen. It may be locked.');
  });
  const [shown, displays] = output.split(' ').map(Number) as [number, number];
  return {
    display: shown,
    displays,
    shrink: (file, side, quality) =>
      powershell(
        `Add-Type -AssemblyName System.Drawing
        $source = [System.Drawing.Image]::FromFile($env:P2A_FILE)
        $scale = [Math]::Min(1, [int]$env:P2A_SIDE / [Math]::Max($source.Width, $source.Height))
        $small = New-Object System.Drawing.Bitmap ([int]($source.Width * $scale)), ([int]($source.Height * $scale))
        $graphics = [System.Drawing.Graphics]::FromImage($small)
        $graphics.InterpolationMode = 'HighQualityBicubic'
        $graphics.DrawImage($source, 0, 0, $small.Width, $small.Height)
        $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -EQ 'image/jpeg'
        $options = New-Object System.Drawing.Imaging.EncoderParameters 1
        $options.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$env:P2A_QUALITY)
        $small.Save($env:P2A_OUT, $codec, $options)`,
        { P2A_FILE: source, P2A_OUT: file, P2A_SIDE: String(side), P2A_QUALITY: String(quality) },
      ),
  };
}

// ------------------------------------------------------------------- Linux

/** A service that started at boot does not know the screen of the user, who logged in later. */
function screenEnvironment(): NodeJS.ProcessEnv | undefined {
  const env = { ...process.env };
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    const { stdout } = spawnSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 5000 });
    for (const [, name, value] of (stdout ?? '').matchAll(/^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_CURRENT_DESKTOP)=(.+)$/gm)) env[name!] = value;
  }
  return env.DISPLAY || env.WAYLAND_DISPLAY ? env : undefined;
}

/** The first tool that is installed, as its command line without the file. They take all displays as one picture. */
function linuxCapture(env: NodeJS.ProcessEnv): string[] | undefined {
  const any = [['gnome-screenshot', '-f'], ['spectacle', '-b', '-n', '-f', '-o']];
  const tools = env.WAYLAND_DISPLAY ? [['grim'], ...any] : [['maim'], ['scrot'], ['import', '-window', 'root'], ...any];
  return tools.find(([command]) => isInstalled(command!));
}

const linuxShrink = () => ['magick', 'convert'].find((command) => isInstalled(command));

async function captureOnLinux(dir: string, _display: number, signal: AbortSignal): Promise<Capture> {
  const env = screenEnvironment();
  if (!env) throw new Error('Nobody is logged in to the screen of this computer, or it has none.');
  const capture = linuxCapture(env);
  const shrink = linuxShrink();
  if (!capture || !shrink) throw new Error(`Install ImageMagick${capture ? '' : env.WAYLAND_DISPLAY ? ' and grim' : ' and scrot'} on the computer to see its screen.`);
  const source = join(dir, 'screen.png');
  await run(capture[0]!, [...capture.slice(1), source], signal, env);
  if (!existsSync(source)) throw new Error('The computer could not take a picture of its screen.');
  return {
    display: 0,
    displays: 1,
    shrink: (file, side, quality) => run(shrink, [source, '-resize', `${side}x${side}>`, '-quality', String(quality), file], signal),
  };
}
