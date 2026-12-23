/**
 * Image work (resize, convert, SVG to PNG) with `sharp`, also inside the
 * production sandbox.
 *
 * `pledge start` runs the app under Node's permission model, which refuses
 * native modules, `sharp` included. Allowing them would void the sandbox, so
 * the unsandboxed launcher does the image work instead: the app sends it the
 * bytes and a fixed set of options over the process channel, and a helper
 * process that starts without the app's environment (no secrets) decodes
 * them. A crash in the image library ends the helper, not the site. The
 * launcher's half is in ./image-helper (this file runs on any runtime).
 */

export const IMAGE_FORMATS = ['jpeg', 'png', 'webp', 'avif', 'gif', 'tiff'] as const;
export type TransformFormat = (typeof IMAGE_FORMATS)[number];

export interface ImageJob {
  format: TransformFormat;
  width?: number;
  height?: number;
  quality?: number;
}

/** Set by the launcher: this process may ask it for image work. */
export const IMAGE_HELPER_ENV = 'PLEDGE_IMAGE_HELPER';

export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_INPUT_BYTES = 50 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 100_000_000;
const JOB_TIMEOUT_MS = 30_000;

export interface JobMessage extends ImageJob {
  pledge: 'image-job';
  id: number;
  input: string;
}
export interface ResultMessage {
  pledge: 'image-result';
  id: number;
  output: string | null;
}

interface SharpPipeline {
  rotate(): SharpPipeline;
  resize(opts: { width?: number; height?: number; fit: string; withoutEnlargement: boolean }): SharpPipeline;
  toFormat(format: string, opts?: { quality?: number }): SharpPipeline;
  toBuffer(): Promise<Buffer>;
}
type Sharp = (input: Buffer, opts: { limitInputPixels: number }) => SharpPipeline;

/**
 * Never load `sharp` in the sandbox. It is refused as a native module, and
 * then tries its WebAssembly build, which npm installs beside it on Linux:
 * that one starts, needs the worker threads the sandbox refuses as well, and
 * blocks the whole server on the second image.
 */
function sandboxed(): boolean {
  return process.env[IMAGE_HELPER_ENV] === '1' || (process as { permission?: unknown }).permission !== undefined;
}

let localSharp: Promise<Sharp | null> | undefined;
function loadSharp(): Promise<Sharp | null> {
  localSharp ??= (async () => {
    try {
      const name = 'sharp';
      const mod = (await import(name)) as { default?: Sharp };
      return mod.default ?? (mod as unknown as Sharp);
    } catch {
      return null;
    }
  })();
  return localSharp;
}

function validInt(v: unknown, max: number): v is number | undefined {
  return v === undefined || (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max);
}

export function validJob(job: ImageJob): boolean {
  return (IMAGE_FORMATS as readonly string[]).includes(job.format)
    && validInt(job.width, MAX_IMAGE_DIMENSION)
    && validInt(job.height, MAX_IMAGE_DIMENSION)
    && validInt(job.quality, 100);
}

/**
 * The transformed image, or `null` when it cannot be made: no `sharp`, or
 * bytes it cannot read. Images are never enlarged.
 */
export async function transformImage(input: Buffer, job: ImageJob): Promise<Buffer | null> {
  if (!validJob(job) || input.byteLength > MAX_INPUT_BYTES) return null;
  const sharp = sandboxed() ? null : await loadSharp();
  if (!sharp) return askLauncher(input, job);
  try {
    // rotate() without an angle applies the camera's orientation, which the
    // output no longer carries.
    let image = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
    if (job.width || job.height) image = image.resize({ width: job.width, height: job.height, fit: 'inside', withoutEnlargement: true });
    // A visitor never waits forever for an image the library is stuck on.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(resolve, JOB_TIMEOUT_MS, null); });
    return await Promise.race([image.toFormat(job.format, job.quality ? { quality: job.quality } : undefined).toBuffer(), late]).finally(() => clearTimeout(timer));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sandboxed side
// ---------------------------------------------------------------------------

let nextId = 1;
const waiting = new Map<number, (output: Buffer | null) => void>();
let listening = false;

function askLauncher(input: Buffer, job: ImageJob): Promise<Buffer | null> {
  const send = process.send?.bind(process);
  if (process.env[IMAGE_HELPER_ENV] !== '1' || !send || !process.connected) return Promise.resolve(null);
  if (!listening) {
    listening = true;
    process.on('message', (raw: unknown) => {
      const msg = raw as ResultMessage | null;
      if (msg?.pledge !== 'image-result') return;
      waiting.get(msg.id)?.(typeof msg.output === 'string' ? Buffer.from(msg.output, 'base64') : null);
    });
    process.on('disconnect', () => {
      for (const done of [...waiting.values()]) done(null);
    });
    // The channel must not keep a stopped server alive.
    process.channel?.unref();
  }
  return new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => done(null), JOB_TIMEOUT_MS);
    const done = (output: Buffer | null) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(output);
    };
    waiting.set(id, done);
    const msg: JobMessage = { pledge: 'image-job', id, input: input.toString('base64'), ...pickJob(job) };
    send(msg, undefined, undefined, (err: Error | null) => {
      if (err) done(null);
    });
  });
}

export function pickJob(job: ImageJob): ImageJob {
  return { format: job.format, width: job.width, height: job.height, quality: job.quality };
}
