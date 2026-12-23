import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { devServerOnlySource } from './dev-client-graph';

describe('dev server: only client modules reach the browser', () => {
  let root: string;
  const write = (file: string, text = 'export {};\n') => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const blocked = (path: string) => devServerOnlySource({ rootDir: root, alias: { '@/lib/*': 'lib/*' }, publicDir: 'public' }, path);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pledge-client-graph-'));
    write('.pledge/dev-route-assets.json', JSON.stringify({
      version: 1,
      fastRefresh: true,
      pages: {
        'app/docs/page.tsx': { path: '/docs', hydration: 'full', scripts: ['/.pledge/gen/client/routes/docs.tsx'] },
        'app/page.tsx': { path: '/', hydration: 'none', scripts: [] },
      },
    }));
    write('.pledge/gen/client/routes/docs.tsx', 'import m0 from "../../../../app/docs/page";\n');
    write('app/docs/page.tsx', "import { a } from './button';\nimport {\n  fmt,\n} from '@/lib/format';\nexport default () => import('./lazy');\n");
    write('app/docs/button.tsx', "export * from '/app/docs/shared.js';\n");
    write('app/docs/shared.ts');
    write('app/docs/lazy.tsx');
    write('lib/format.ts');
    write('app/page.tsx', "import { db } from './lib/db';\n");
    write('app/lib/db.ts');
    write('app/api/orders/route.ts');
    write('app/docs/keys.server.ts');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('forwards everything a client entry reaches', () => {
    for (const p of ['/app/docs/page.tsx', '/app/docs/button.tsx', '/app/docs/shared.ts', '/app/docs/lazy.tsx', '/lib/format.ts', '/.pledge/gen/client/routes/docs.tsx']) {
      expect(blocked(p), p).toBeNull();
    }
  });

  it('refuses API routes, server helpers and pages without client JavaScript', () => {
    expect(blocked('/app/api/orders/route.ts')).toBe('app/api/orders/route.ts');
    expect(blocked('/app/lib/db.ts')).toBe('app/lib/db.ts');
    expect(blocked('/app/page.tsx')).toBe('app/page.tsx');
  });

  it('refuses them however the path is spelled', () => {
    const fs = `/@fs/${root.replace(/\\/g, '/').replace(/^\//, '')}/app/lib/db.ts`;
    for (const p of ['/app/api/orders/%72oute.ts', '//app/lib/db.ts', '/app/docs/../lib/db.ts', '/app/lib/db', '/app/lib/db.js', '/app%5Clib%5Cdb.ts', fs]) {
      expect(blocked(p), p).not.toBeNull();
    }
    if (process.platform === 'win32') expect(blocked('/APP/lib/DB.ts')).toBe('app/lib/db.ts');
  });

  it('refuses *.server files and routes even when a client module imports them', () => {
    write('app/docs/lazy.tsx', "import './keys.server';\nimport '../api/orders/route';\n");
    expect(blocked('/app/docs/keys.server.ts')).toBe('app/docs/keys.server.ts');
    expect(blocked('/app/api/orders/route.ts')).toBe('app/api/orders/route.ts');
  });

  it('never sends pledge.config.ts, even when a client module imports it', () => {
    write('pledge.config.ts');
    write('app/docs/lazy.tsx', "import '../../pledge.config';\n");
    for (const p of ['/pledge.config.ts', '/pledge.config', '/%70ledge.config.ts']) expect(blocked(p), p).toBe('pledge.config.ts');
  });

  it('sees an import added after the first request', () => {
    write('app/docs/new.ts');
    expect(blocked('/app/docs/new.ts')).toBe('app/docs/new.ts');
    write('app/docs/lazy.tsx', "import './new';\n");
    expect(blocked('/app/docs/new.ts')).toBeNull();
  });

  it('leaves packages, public files and unknown paths to the bundler', () => {
    write('node_modules/x/index.js');
    write('public/app/lib/db.ts');
    for (const p of ['/node_modules/x/index.js', '/app/lib/db.ts', '/app/missing.ts', '/@id/react', '/app/globals.css']) expect(blocked(p), p).toBeNull();
  });

  it('without an entry table only routes and *.server files are refused', () => {
    rmSync(join(root, '.pledge/dev-route-assets.json'));
    expect(blocked('/app/lib/db.ts')).toBeNull();
    expect(blocked('/app/api/orders/route.ts')).toBe('app/api/orders/route.ts');
  });
});
