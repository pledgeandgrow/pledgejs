/**
 * Two `pledge dev` in one project (one open in a terminal, one started by
 * `npm test`) share `.pledge/`. Files both need are only written when they
 * change, and a second start leaves the first one's transforms alone.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SESSIONS_DIR = '.pledge/dev-sessions';

/** Writes `text` unless the file has it already; readers never see half a file. */
export function writeSharedFile(path: string, text: string): void {
  try {
    if (readFileSync(path, 'utf-8') === text) return;
  } catch {
    /* not there yet */
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf-8');
  try {
    renameSync(tmp, path);
  } catch {
    // Windows refuses to replace a file another process has open.
    writeFileSync(path, text, 'utf-8');
    rmSync(tmp, { force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0: only asks
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Notes this process as a dev session of the project; `alone` is false while another one runs. */
export function openDevSession(rootDir: string): { alone: boolean; close(): void } {
  const dir = join(rootDir, SESSIONS_DIR);
  mkdirSync(dir, { recursive: true });
  let alone = true;
  for (const name of readdirSync(dir)) {
    const pid = Number(name);
    if (pid === process.pid) continue;
    if (Number.isInteger(pid) && pid > 0 && isRunning(pid)) alone = false;
    else rmSync(join(dir, name), { force: true });
  }
  const own = join(dir, String(process.pid));
  writeFileSync(own, '');
  const close = () => {
    process.off('exit', close);
    rmSync(own, { force: true });
  };
  process.once('exit', close);
  return { alone, close };
}
