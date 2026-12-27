import { execFile } from 'node:child_process';

export interface LastCommit {
  /** Seconds since 1970. */
  time: string;
  /** The abbreviated hash. */
  short: string;
}

/** The checkout's last commit, or undefined outside git. Asked in the background: starting git takes a while. */
export function lastCommit(cwd: string): Promise<LastCommit | undefined> {
  return new Promise((done) => {
    execFile('git', ['log', '-1', '--no-show-signature', '--format=%ct %h'], { cwd, encoding: 'utf-8', windowsHide: true }, (err, out) => {
      const found = err ? null : /^(\d+) ([0-9a-f]+)$/.exec(out.trim());
      done(found ? { time: found[1], short: found[2] } : undefined);
    });
  });
}
