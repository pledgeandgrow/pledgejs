/**
 * The launcher's half of ./image-transform: answers the image jobs of
 * sandboxed server processes from a separate helper process.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MAX_INPUT_BYTES, MAX_INPUT_PIXELS, pickJob, validJob, type JobMessage, type ResultMessage } from './image-transform';

/** Runs in the helper process: `node -e <this> <path to sharp>`. */
const HELPER_SOURCE = `
const sharp = require(process.argv[1]);
let told = false;
process.on('disconnect', () => process.exit(0));
process.on('message', async (m) => {
  let output = null;
  try {
    let image = sharp(Buffer.from(m.input, 'base64'), { limitInputPixels: ${MAX_INPUT_PIXELS} }).rotate();
    if (m.width || m.height) image = image.resize({ width: m.width, height: m.height, fit: 'inside', withoutEnlargement: true });
    output = (await image.toFormat(m.format, m.quality ? { quality: m.quality } : undefined).toBuffer()).toString('base64');
  } catch (err) {
    if (!told) console.error('[pledgestack] An image could not be converted (said once): ' + (err && err.message));
    told = true;
  }
  process.send({ id: m.id, output });
});
`;

/** What the helper process gets from the environment: what an OS needs to start Node and find fonts, no app secrets. */
const HELPER_ENV = ['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'LD_LIBRARY_PATH', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE'];

function resolveSharp(from: readonly string[]): string | null {
  for (const base of from) {
    try {
      return createRequire(base).resolve('sharp');
    } catch {
      // Not installed there.
    }
  }
  return null;
}

type ImageClient = Pick<ChildProcess, 'on' | 'send' | 'connected'>;

/**
 * Answers the image jobs of sandboxed server processes. The helper process
 * starts with the first job. Returns `null` when `sharp` is not installed.
 */
export function createImageHelper(
  rootDir: string,
  /** Where `sharp` is looked up: this package, then the app. */
  resolveFrom: readonly string[] = [import.meta.url, join(rootDir, 'package.json')],
): { serve(client: ImageClient): void; close(): void } | null {
  const sharpPath = resolveSharp(resolveFrom);
  if (!sharpPath) return null;

  let helper: ChildProcess | undefined;
  let closed = false;
  let failures = 0;
  let jobId = 1;
  const jobs = new Map<number, { client: ImageClient; id: number }>();

  const reply = (client: ImageClient, id: number, output: string | null): void => {
    if (!client.connected) return;
    const msg: ResultMessage = { pledge: 'image-result', id, output };
    client.send(msg, () => undefined);
  };

  const start = (): ChildProcess => {
    const env: NodeJS.ProcessEnv = {};
    for (const name of HELPER_ENV) if (process.env[name] !== undefined) env[name] = process.env[name];
    const child = spawn(process.execPath, ['-e', HELPER_SOURCE, sharpPath], {
      env,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true,
    });
    child.on('message', (raw: unknown) => {
      const { id, output } = raw as { id: number; output: string | null };
      const job = jobs.get(id);
      jobs.delete(id);
      failures = 0;
      if (job) reply(job.client, job.id, output);
    });
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      helper = undefined;
      failures++;
      for (const job of jobs.values()) reply(job.client, job.id, null);
      jobs.clear();
    };
    child.on('exit', end);
    child.on('error', end);
    // The helper alone must not keep the launcher running.
    child.unref();
    child.channel?.unref();
    return child;
  };

  return {
    serve(client) {
      client.on('message', (raw: unknown) => {
        const msg = raw as JobMessage | null;
        if (msg?.pledge !== 'image-job') return;
        // The sender is sandboxed code: only well-formed jobs go further. A
        // helper that keeps dying is not started again.
        if (closed || failures >= 5 || typeof msg.input !== 'string' || msg.input.length > MAX_INPUT_BYTES * 1.4 || !validJob(msg)) {
          reply(client, msg.id, null);
          return;
        }
        helper ??= start();
        const id = jobId++;
        jobs.set(id, { client, id: msg.id });
        helper.send({ id, input: msg.input, ...pickJob(msg) }, (err) => {
          if (err && jobs.delete(id)) reply(client, msg.id, null);
        });
      });
    },
    close() {
      closed = true;
      helper?.kill();
    },
  };
}
