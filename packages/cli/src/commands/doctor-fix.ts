/**
 * `pledge doctor --fix` (ROADMAP-2 goal 123): safe automatic fixes for the
 * problems doctor reports. A fix is "safe" when it only creates a missing
 * file or adds a missing setting, never deletes or rewrites user code,
 * never installs packages and never touches the environment. Everything
 * else keeps its printed `fix:` advice.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PledgeConfig } from 'pledgestack-shared';

export type DoctorFixId = 'app-dir' | 'root-page' | 'root-layout' | 'tsconfig-jsx' | 'gitignore-env';

const PAGE = `export default function Home() {
  return <h1>Hello from PledgeStack</h1>;
}
`;

const LAYOUT = `import type { ReactNode } from 'react';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`;

/** Each fix returns what it did, or null when there was nothing to do. */
export const DOCTOR_FIXES: Record<DoctorFixId, (config: PledgeConfig) => string | null> = {
  'app-dir': (config) => {
    const dir = join(config.rootDir, config.appDir);
    if (existsSync(dir)) return null;
    mkdirSync(dir, { recursive: true });
    return `created ${config.appDir}/`;
  },
  'root-page': (config) => {
    const dir = join(config.rootDir, config.appDir);
    const file = join(dir, 'page.tsx');
    if (['page.tsx', 'page.jsx', 'page.ts', 'page.js', 'page.mdx'].some((f) => existsSync(join(dir, f)))) return null;
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, PAGE, { flag: 'wx' });
    return `created ${config.appDir}/page.tsx`;
  },
  'root-layout': (config) => {
    const dir = join(config.rootDir, config.appDir);
    if (['layout.tsx', 'layout.jsx', 'layout.ts', 'layout.js'].some((f) => existsSync(join(dir, f)))) return null;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'layout.tsx'), LAYOUT, { flag: 'wx' });
    return `created ${config.appDir}/layout.tsx`;
  },
  'tsconfig-jsx': (config) => {
    const file = join(config.rootDir, 'tsconfig.json');
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf-8');
    let json: { compilerOptions?: Record<string, unknown> };
    try {
      json = JSON.parse(raw) as typeof json;
    } catch {
      // tsconfig with comments: not rewritten (it would lose them).
      return null;
    }
    if (json.compilerOptions?.jsx) return null;
    json.compilerOptions = { ...(json.compilerOptions ?? {}), jsx: 'react-jsx' };
    const indent = /^( +|\t)"/m.exec(raw)?.[1] ?? '  ';
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    writeFileSync(file, JSON.stringify(json, null, indent).replace(/\n/g, eol) + eol);
    return 'set compilerOptions.jsx = "react-jsx" in tsconfig.json';
  },
  'gitignore-env': (config) => {
    const file = join(config.rootDir, '.gitignore');
    const raw = existsSync(file) ? readFileSync(file, 'utf-8') : '';
    if (/^\.env\*?\s*$/m.test(raw) || /^\.env\*/m.test(raw)) return null;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const prefix = raw && !raw.endsWith('\n') ? eol : '';
    appendFileSync(file, `${prefix}# environment files hold secrets (pledge doctor --fix)${eol}.env*${eol}!.env.example${eol}`);
    return "added '.env*' to .gitignore";
  },
};

/** Applies every distinct fix named by `diagnostics`; returns what was done. */
export function applyDoctorFixes(config: PledgeConfig, diagnostics: ReadonlyArray<{ fixId?: DoctorFixId }>): string[] {
  const done: string[] = [];
  const seen = new Set<DoctorFixId>();
  // Order matters: the app dir before the files inside it.
  const order: DoctorFixId[] = ['app-dir', 'root-layout', 'root-page', 'tsconfig-jsx', 'gitignore-env'];
  const wanted = new Set(diagnostics.map((d) => d.fixId).filter((x): x is DoctorFixId => !!x));
  for (const id of order) {
    if (!wanted.has(id) || seen.has(id)) continue;
    seen.add(id);
    const r = DOCTOR_FIXES[id](config);
    if (r) done.push(r);
  }
  return done;
}
