import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { lastCommit } from './last-commit';
import { ensureSourceDateEpoch } from './verify';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('gives the time and the short hash of the last commit, and nothing outside git', async () => {
  dir = mkdtempSync(join(tmpdir(), 'pledge-commit-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf-8', env: { ...process.env, GIT_COMMITTER_DATE: '1700000000 +0000' } }).trim();
  expect(await lastCommit(dir)).toBeUndefined();
  expect(await ensureSourceDateEpoch(dir, {})).toBeUndefined();
  git('init', '-q');
  expect(await lastCommit(dir)).toBeUndefined();
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'x');
  expect(await lastCommit(dir)).toEqual({ time: '1700000000', short: git('rev-parse', '--short', 'HEAD') });
  const env: NodeJS.ProcessEnv = {};
  expect(await ensureSourceDateEpoch(dir, env)).toBe('1700000000');
  expect(env.SOURCE_DATE_EPOCH).toBe('1700000000');
});
