/**
 * PJ-74 — env-prefix contract test.
 *
 * The dev-token channel depends on one invariant: `PLEDGEPACK_DEV_TOKEN`
 * must NEVER match PledgePack's browser `envPrefix` (default `PLEDGE_`),
 * or the token would be inlined into shipped client bundles. Two layers
 * pin this:
 *
 *   - PledgePack side: `INTERNAL_ENV_DENYLIST` in `crates/core/src/env.rs`
 *     excludes internal vars from `get_with_prefixes`/`inject_into_code`/
 *     `inline_process_env` regardless of configured prefix — and its own
 *     test asserts every denylisted name still matches `PLEDGE_`.
 *   - This side: the checks below pin the env name and its non-prefix
 *     property, and verify every consumer site reads the SAME variable.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { securityPresetEnv } from './index';

const DEV_TOKEN_ENV = 'PLEDGEPACK_DEV_TOKEN';
const PLEDGEPACK_BROWSER_PREFIX = 'PLEDGE_';

describe('PLEDGEPACK_DEV_TOKEN env contract (PJ-74)', () => {
  it('does not collide with the default browser env prefix', () => {
    expect(DEV_TOKEN_ENV.startsWith(PLEDGEPACK_BROWSER_PREFIX)).toBe(false);
    // And can't be swallowed by an over-broad configured prefix either —
    // the Rust-side denylist (is_internal_env) overrides env_prefix.
  });

  it('every consumer site reads the same variable name', () => {
    const sites = [
      'packages/bundler-pledgepack/src/index.ts',
      'packages/shared/src/transforms.ts',
      'packages/server/src/node.ts',
    ];
    for (const site of sites) {
      const src = readFileSync(new URL(`../../../${site}`, import.meta.url), 'utf-8');
      expect(src.includes(DEV_TOKEN_ENV), `${site} must read ${DEV_TOKEN_ENV}`).toBe(true);
    }
  });

  it('securityPresetEnv raises strict only (PJ-76)', () => {
    const base = { rootDir: '/x', outDir: 'dist' } as Parameters<typeof securityPresetEnv>[0];
    expect(securityPresetEnv({ ...base, security: 'strict' })).toEqual({
      PLEDGE_SECURITY_PRESET: 'strict',
    });
    expect(securityPresetEnv({ ...base, security: 'standard' })).toEqual({});
    expect(securityPresetEnv(base)).toEqual({});
  });

  it('the PledgePack consumer name matches (sibling checkout, if present)', () => {
    // pledgepack is a separate repo checked out beside pledgejs — skip when
    // the sibling isn't there (CI, published package, bare checkout).
    const url = new URL('../../../../pledgepack/crates/cli/src/main.rs', import.meta.url);
    let src = '';
    try {
      src = readFileSync(url, 'utf-8');
    } catch {
      return; // sibling checkout absent — contract lives in pledgepack's own tests
    }
    expect(src.includes(`"${DEV_TOKEN_ENV}"`)).toBe(true);
  });
});

/**
 * PJ-75 ⇄ PP: HTML-embedded serializer parity. Both sides must escape `<`
 * as `<` when embedding JSON/string literals inside <script> — a raw
 * `</script>` or `<!--` in data terminates the tag and injects markup.
 * TS side: `render-security.ts` (Section A); Rust side: `js_str` in
 * crates/core/src/bundle.rs.
 */
describe('Rust↔TS serializer parity (PJ-75)', () => {
  it('the TS serializer escapes < as <', async () => {
    const { escapeJsonForScript } = await import('pledgestack-shared');
    const out = escapeJsonForScript(JSON.stringify({ x: '</script><script>alert(1)//' }));
    expect(out).not.toContain('</script>');
    expect(out).toContain('\\u003c');
  });

  it('the Rust js_str uses the same < escape (sibling checkout, if present)', () => {
    const url = new URL('../../../../pledgepack/crates/core/src/bundle.rs', import.meta.url);
    let src = '';
    try {
      src = readFileSync(url, 'utf-8');
    } catch {
      return; // sibling absent — contract pinned on pledgepack's own tests
    }
    expect(src).toContain('\'<\' => out.push_str("\\\\u003c")');
  });
});
