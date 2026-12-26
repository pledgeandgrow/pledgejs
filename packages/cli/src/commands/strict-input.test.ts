import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findStrictRawInput, strictRawInputMessage } from './strict-input';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function app(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), 'pledge-strict-input-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe('pledge build finds raw input reads of a strict app', () => {
  it('names each read, also under another name, and leaves writes, comments, tests and other functions alone', () => {
    const rootDir = app({
      'app/lib/app.ts': "import { cookies, headers as h } from 'pledgestack/server';\n// cookies()\nexport const role = async () => (await cookies()).role;\nexport const agent = () => h();\nexport const set = () => cookies((jar) => { jar.set('a', 'b'); });\n",
      'app/own.ts': "const cookies = () => 1;\nexport const x = cookies(); // not from 'pledgestack/server'\n",
      'tests/app.test.ts': "import { cookies } from 'pledgestack/server';\ncookies();\n",
      'node_modules/dep/index.js': "import { cookies } from 'pledgestack/server';\ncookies();\n",
    });
    const calls = findStrictRawInput({ rootDir, security: 'strict' });
    expect(calls).toEqual([{ file: 'app/lib/app.ts', line: 3, helper: 'cookies' }, { file: 'app/lib/app.ts', line: 4, helper: 'headers' }]);
    expect(strictRawInputMessage(calls)).toContain('app/lib/app.ts:3  cookies()');
    expect(findStrictRawInput({ rootDir, security: 'standard' })).toEqual([]);
  });
});
