import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { safePath, trySafePath, PathEscapeError } from './safe-path';

let dir: string;
let root: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'safepath-'));
  root = join(dir, 'root');
  mkdirSync(join(root, 'sub'), { recursive: true });
  writeFileSync(join(root, 'sub', 'a.txt'), 'a');
  mkdirSync(join(dir, 'outside'));
  writeFileSync(join(dir, 'outside', 'secret.txt'), 's');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** ROADMAP goal 37 — SafePath for file access. */
describe('safePath', () => {
  it('resolves contained paths to absolute paths', () => {
    expect(safePath(root, 'sub/a.txt')).toBe(join(root, 'sub', 'a.txt'));
    expect(safePath(root, 'sub/new/file.bin')).toBe(join(root, 'sub', 'new', 'file.bin'));
    expect(safePath(root, '')).toBe(root);
  });

  it.each([
    ['../outside/secret.txt'],
    ['sub/../../outside/secret.txt'],
    ['sub\\..\\..\\outside'],
    ['/etc/passwd'],
    ['\\\\server\\share\\x'],
    ['C:\\Windows\\win.ini'],
    ['C:relative'],
    ['a\0.txt'],
  ])('rejects %j', (p) => {
    expect(() => safePath(root, p)).toThrow(PathEscapeError);
    expect(trySafePath(root, p)).toBeNull();
  });

  it('rejects a symlink that escapes the root', () => {
    try {
      symlinkSync(join(dir, 'outside'), join(root, 'link'), 'junction');
    } catch {
      return; // symlinks unavailable (unprivileged Windows) — nothing to test
    }
    expect(() => safePath(root, 'link/secret.txt')).toThrow(/symlink/);
    expect(() => safePath(root, 'link/not-yet-there.txt')).toThrow(/symlink/);
  });
});
