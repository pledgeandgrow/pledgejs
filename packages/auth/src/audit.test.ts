import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLogger } from './audit';

describe('AuditLogger', () => {
  it('creates nested log directories for native (backslash on Windows) paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pledge-audit-'));
    try {
      const file = join(root, 'nested', 'deeper', 'audit.log');
      const logger = new AuditLogger({ filePath: file, console: false });
      await logger.logAuth('login', 'u1');
      const content = await readFile(file, 'utf8');
      expect(JSON.parse(content.trim()).action).toBe('auth:login');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('AuditLogger without the right to write', () => {
  it('says once that entries are lost, and how to allow the folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pledge-audit-no-'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // A file where the folder should be: every write fails.
      await writeFile(join(root, 'data'), '');
      const logger = new AuditLogger({ filePath: join(root, 'data', 'audit.log'), console: false });
      for (let i = 0; i < 3; i++) await logger.logAuth('login', 'u1');
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0][0]).toMatch(/entries are lost[\s\S]*'fs:write:\.\/data'/);
    } finally {
      error.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('AuditLogger rotation', () => {
  it('rotates once maxFileSize is exceeded and keeps at most maxFiles rotated files', async () => {
    const { readdir } = await import('node:fs/promises');
    const root = await mkdtemp(join(tmpdir(), 'pledge-audit-rot-'));
    try {
      const file = join(root, 'audit.log');
      const logger = new AuditLogger({ filePath: file, console: false, maxFileSize: 300, maxFiles: 2 });
      await Promise.all(Array.from({ length: 30 }, (_, i) => logger.logAuth('login', `user-${i}`)));
      const files = (await readdir(root)).sort();
      expect(files).toEqual(['audit.log', 'audit.log.1', 'audit.log.2']);
      const current = await readFile(file, 'utf8');
      expect(Buffer.byteLength(current)).toBeLessThanOrEqual(300);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
