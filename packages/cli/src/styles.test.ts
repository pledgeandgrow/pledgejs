import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createDevStyles, precompileStyles, usesTailwind } from './styles';

describe('Tailwind stylesheets', () => {
  let rootDir: string;
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(rootDir, file)), { recursive: true });
    writeFileSync(join(rootDir, file), text);
  };
  const read = (file: string) => readFileSync(join(rootDir, file), 'utf-8');
  const config = (tailwind = true) => ({ rootDir, appDir: 'app', outDir: '.pledge', tailwind });
  const compiled = '.pledge-cache/css/app/globals.css';
  const client = '.pledge/__pledge__/client.css';

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'pledge-styles-'));
    // No tailwindcss in the app: pledgestack brings its own.
    write('package.json', '{"name":"app"}');
    write('app/globals.css', '@import "tailwindcss";\n@theme { --color-brand: #123456; }\n.card { @apply rounded p-4; }\n');
    write('app/page.tsx', 'export default () => <h1 className="flex text-brand bg-[var(--accent)] md:hover:underline">x</h1>;');
  });
  afterEach(() => rmSync(rootDir, { recursive: true, force: true }));

  it('generates the utilities the source uses, without tailwindcss in the app', async () => {
    expect(await precompileStyles(config())).toEqual(['app/globals.css']);
    const css = read(compiled);
    for (const part of ['.flex {', '.text-brand {', '.bg-\\[var\\(--accent\\)\\]', '.md\\:hover\\:underline', '.card {', '@layer base']) expect(css).toContain(part);
    expect(css).not.toContain('@import');
    expect(css).not.toContain('@apply');
    expect(css).not.toContain('.grid {');
  });

  it('does not read class names from earlier builds, so a rebuild gives the same file', async () => {
    await precompileStyles(config());
    const first = read(compiled);
    for (const dir of ['.pledge/server', '.pledge-verify/server', '.pledge-cache/styles']) write(`${dir}/old.js`, 'const c = "grid italic";');
    await precompileStyles(config());
    expect(read(compiled)).toBe(first);
  });

  it('leaves plain CSS alone and drops a stylesheet that stopped using Tailwind', async () => {
    await precompileStyles(config());
    write('app/globals.css', '/* @import "tailwindcss" */ body { margin: 0 }');
    expect(await precompileStyles(config())).toEqual([]);
    expect(existsSync(join(rootDir, compiled))).toBe(false);
  });

  it('does nothing with tailwind: false', async () => {
    expect(await precompileStyles(config(false))).toEqual([]);
  });

  it('names the file when it cannot be compiled', async () => {
    write('app/globals.css', '@import "tailwindcss";\n.a { @apply no-such-class; }');
    await expect(precompileStyles(config())).rejects.toThrow(/could not compile app\/globals\.css.*no-such-class/s);
  });

  it('dev: client.css follows the source, and keeps the last good styles on an error', async () => {
    const styles = createDevStyles(config());
    await styles();
    expect(read(client)).toContain('.flex {');
    write('app/page.tsx', '<h1 className="grid" />');
    await Promise.all([styles(), styles(), styles()]);
    expect(read(client)).toContain('.grid {');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    write('app/globals.css', '@import "tailwindcss";\n.a { @apply no-such-class; }');
    await styles();
    await styles();
    // Ours once, however many requests fail (Tailwind logs its own too).
    expect(error.mock.calls.filter(([m]) => String(m).startsWith('[pledgestack]'))).toHaveLength(1);
    error.mockRestore();
    expect(read(client)).toContain('.grid {');
  });

  it('dev: client.css has the plain CSS the root layout imports, with working url()s', async () => {
    write('app/layout.tsx', "import './globals.css';\nimport './theme/print.css';\nexport default ({ children }) => children;");
    write('app/theme/print.css', '.logo { background: url("../logo.png") } .x { background: url(data:image/png;base64,AA) }');
    await createDevStyles(config())();
    expect(read(client)).toContain('url("/app/logo.png")');
    expect(read(client)).toContain('url(data:image/png;base64,AA)');
  });

  it('knows which stylesheets need Tailwind', () => {
    for (const css of ['@import "tailwindcss";', "@import 'tailwindcss/theme' layer(theme);", '@tailwind utilities;', '.a{@apply flex;}', '@theme{}']) expect(usesTailwind(css), css).toBe(true);
    for (const css of ['', 'body{}', '@import "./a.css";', '/* @apply flex; */']) expect(usesTailwind(css), css).toBe(false);
  });
});
