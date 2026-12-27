# PledgeStack ↔ PledgePack Contract v2

> Created 2026-12-11. The interface both repos build against while working
> through their `ROADMAP.md` goals. Neither side changes this contract alone:
> if a part is unworkable, implement the closest compatible behaviour and
> write the problem in [CONTRACT-NOTES.md](CONTRACT-NOTES.md) (append-only,
> dated, with repo name). At the end, each repo copies this file to
> `docs/CONTRACT.md` unchanged.
>
> **Status 2026-12-27:** [CONTRACT-V3.md](CONTRACT-V3.md) (2026-12-12)
> extends this contract — every v2 rule below stays in force unless v3
> replaces it.

## 1. Versions

| Item | v1 (today) | v2 (this contract) |
|---|---|---|
| pledgepack package | 0.4.2 | **0.5.0** (breaking) |
| Route manifest `schema_version` | 1 | **2** (v1 fields kept) |
| Build policy file | none | `schema_version` **1** |
| Diagnostics file | none | `schema_version` **1** |
| `X-Pledgepack-Schema-Version` dev header | existing value | **2** |

- pledgepack 0.5.0 always writes manifest v2.
- pledgejs requires manifest v2 and pledgepack ≥ 0.5.0. Until 0.5.0 is
  published, pledgejs tests use a local binary through `PLEDGEPACK_BINARY`
  (see §9). Do not publish to npm or crates.io.

## 2. Framework selection

pledgepack runs its PledgeStack adapter **only** when given
`--framework pledgestack` or a build policy (§3). With neither, it is a plain
bundler: no sitemap, no `__pledge_ps_manifest.json`. pledgejs always passes
both `--framework pledgestack` and `--policy`.

## 3. Build policy (input, written by pledgejs)

pledgejs writes `.pledge/build-policy.json` before every `build` and `dev`
and passes `--policy <path>`. pledgepack rejects unknown `schema_version`,
unknown top-level keys and prototype keys (`__proto__`, `constructor`,
`prototype`).

```json
{
  "schema_version": 1,
  "mode": "strict",
  "framework": "pledgestack",
  "client_entries": ["app/**/*.client.tsx", ".pledge/client-entry.tsx"],
  "server_only": {
    "markers": ["server-only", "@pledgestack/server", "@pledgestack/auth", "@pledgestack/secret"],
    "patterns": ["**/*.server.ts", "**/*.server.tsx", "app/**/actions.ts"]
  },
  "secrets": {
    "markers": ["@pledgestack/secret"],
    "public_env_prefix": "PUBLIC_"
  },
  "capabilities": {
    "modules": {
      "app/orders/**": ["db", "net:api.stripe.com"],
      "app/uploads/**": ["fs:read:./uploads", "fs:write:./uploads"]
    },
    "packages": { "sharp": ["fs:read"] },
    "default_app": [],
    "default_package": []
  },
  "js_budgets": { "default": 150000, "routes": { "/orders": 220000 } },
  "csp": { "inline_scripts": "forbid", "trusted_types_policies": ["pledge", "pledge#hmr"] },
  "sri": "sha384",
  "reproducible": true
}
```

- `mode`: `"strict"` turns budget and CSP warnings into errors; `"standard"`
  keeps them as warnings. Capability, secret and boundary violations are
  errors in both modes.
- Globs are relative to the project root, POSIX separators.

### Capability vocabulary

| Capability | Granted access (pledgepack maps imports and globals to these) |
|---|---|
| `fs`, `fs:read[:<path>]`, `fs:write[:<path>]` | `node:fs`, `fs`, `fs/promises`, `node:fs/promises` |
| `net`, `net:<host>` | `node:net`, `http`, `https`, `http2`, `dgram`, `tls`, `dns`, and use of global `fetch`/`WebSocket` (statically detected) |
| `process` | `child_process`, `worker_threads`, `cluster` |
| `env` | `process.env` access (static member or computed) |
| `eval` | `vm`, `eval(`, `new Function(` |
| `db` | imports of `@pledgestack/db` |

- Host and path qualifiers are recorded in the manifest for pledgejs to
  enforce at run time (egress allowlist, Node `--permission`). pledgepack
  checks only the capability name at build time.
- A module's effective grant = its matching `modules` entries, else
  `default_app` for app code or `packages[name]` / `default_package` for
  `node_modules`.
- The check follows the static import graph. Dynamic `import()` with a
  non-literal specifier needs `eval`.

## 4. Diagnostics (output, written by pledgepack)

On any error-severity violation pledgepack exits with **code 3** and writes
`.pledge/build-diagnostics.json`. It also writes the file (with warnings) on
success. pledgejs prints these in the CLI and shows them in the devtools
security panel.

```json
{
  "schema_version": 1,
  "diagnostics": [
    {
      "code": "PP-CAP-001",
      "severity": "error",
      "message": "module app/orders/page.ts uses capability fs, which is not granted",
      "module": "app/orders/page.ts",
      "capability": "fs",
      "import_chain": ["app/orders/page.ts", "lib/report.ts", "node:fs"],
      "route": "/orders"
    }
  ]
}
```

| Code | Meaning | Severity |
|---|---|---|
| `PP-CAP-001` | Module reaches an ungranted capability | error |
| `PP-SEC-001` | A secret marker module is reachable from a client entry | error |
| `PP-SEC-002` | Non-`PUBLIC_` env var referenced from client code | error |
| `PP-BND-001` | A server-only module is reachable from a client entry | error |
| `PP-BUD-001` | Route JS exceeds its budget | warning (error in strict) |
| `PP-CSP-001` | Inline script emitted where `inline_scripts: forbid` | warning (error in strict) |
| `PP-POL-001` | Invalid build policy | error |

## 5. Route manifest v2 (output, written by pledgepack)

`__pledge_ps_manifest.json` keeps every v1 field and adds:

```json
{
  "schema_version": 2,
  "pledgepack_version": "0.5.0",
  "routes": [
    {
      "path": "/orders",
      "file": "server/app/orders/page.js",
      "client_assets": [
        { "file": "client/orders.3f9a1c.js", "integrity": "sha384-…", "bytes": 48213, "kind": "script" }
      ],
      "js_bytes": 48213,
      "capabilities": ["db", "net:api.stripe.com"]
    }
  ],
  "csp": { "script_hashes": [], "style_hashes": ["sha256-…"] },
  "build": { "inputs_hash": "sha256-…", "reproducible": true, "policy_hash": "sha256-…" },
  "capabilities_report": { "sharp": ["fs"], "app/orders/page.ts": ["db", "net"] }
}
```

- Every `file` stays under the output dir (pledgejs keeps its
  path-containment check).
- The signature envelope (`signature`, `public_key`) and canonical JSON stay
  exactly as in v1.
- `integrity` uses the policy's `sri` algorithm.

## 6. HTML and runtime output

- In `inline_scripts: forbid` mode pledgepack emits no inline `<script>`.
  Any inline style it must emit is hashed into `csp.style_hashes`.
- Every emitted `<script>`/`<link rel=stylesheet>` carries `integrity` and
  `crossorigin`.
- HTML without `<head>` gets one; nothing is written outside `<html>`.
- pledgepack's runtime and HMR client assign to DOM sinks only through a
  Trusted Types policy named `pledge#hmr` (dev) or not at all (prod).
  pledgejs's default CSP lists the policies from `csp.trusted_types_policies`.
- Production output carries no absolute paths and no source maps unless
  `sourcemap` is set explicitly.

## 7. Reproducible builds and verify

- With `reproducible: true`, the same inputs give byte-identical output:
  sorted iteration, no timestamps (honour `SOURCE_DATE_EPOCH`), relative paths.
- `build.inputs_hash` covers sources, lockfile, policy and pledgepack version.
- `pledgepack verify-dist <dir> --against <dir2>` exits 0 when both trees are
  byte-identical, else 1 with the differing files listed.
- pledgejs `pledge verify` rebuilds into a temp dir and calls `verify-dist`.

## 8. Ownership of shared goals

| Topic | pledgepack goals | pledgejs goals | Owner of runtime behaviour |
|---|---|---|---|
| Capability check | PP-31, PP-41 | PJ-44, PJ-45, PJ-46, PJ-47 | pledgepack: build check; pledgejs: policy, runtime enforcement |
| Secret leak | PP-32 | PJ-41, PJ-42 | pledgepack: graph check; pledgejs: `Secret<T>` and markers |
| Server/client boundary | PP-33 | PJ-43 | same split |
| CSP, SRI, Trusted Types | PP-34–37 | PJ-38, PJ-56 | pledgepack: output and hashes; pledgejs: headers |
| JS budgets, islands | PP-63, PP-64 | PJ-79 | pledgepack: measure and enforce; pledgejs: budgets and UI |
| Reproducible / verify | PP-38, PP-39 | PJ-96 | pledgepack: deterministic output and `verify-dist`; pledgejs: `pledge verify` |
| Diagnostics display | — | PJ-86, PJ-89 | pledgejs |
| HTML injection fix | PP-1 | PJ-19 | pledgepack |
| Default framework | PP-13 | PJ-11 | pledgepack |
| Request limits, CSRF, sessions, server actions | PP-75, PP-76 | existing server/auth code | **pledgejs**; pledgepack closes these as handed over |
| `.psx` codegen | PP-77 | PJ-24, PJ-25, PJ-27 | removed on both sides |
| `security init` | PP-92 | PJ-89 | dropped; `pledge doctor` covers it |
| Hydration serialization | PP-44 | existing client code | **pledgejs** if pledgepack's adapter does not serialize |
| Removed adapters / renderers | PP-21–24 | PJ-21–23 | both remove; React only |
| Cross-repo CI | PP-98 | PJ-91 | both, sharing §9 |

## 9. Cross-repo verification

- **Fixtures (owned by pledgejs):** `pledgejs/fixtures/contract-app/` is a
  small PledgeStack app with one route per rule. Each variant should trigger
  exactly one diagnostic code from §4, and the `ok` variant should build
  clean.
- **Golden files (owned by pledgepack):** `pledgepack/tests/fixtures/contract/`
  holds `build-policy.json`, `manifest-v2.json` and `diagnostics.json`
  examples matching this document. pledgejs copies them to
  `packages/bundler-pledgepack/test/fixtures/contract/` and validates its
  parsers against them.
- **Script (owned by pledgejs):** `scripts/contract-e2e.mjs`
  - uses `PLEDGEPACK_BINARY` (a local `pledgepack/target/release/pledge[.exe]`);
  - builds every fixture variant;
  - asserts each expected exit code and diagnostic code;
  - validates the manifest v2 and its signature;
  - checks that SRI and CSP hashes match the emitted files;
  - builds `ok` twice and runs `pledge verify`.
- **CI:** both repos' CI check out the sibling repo and run
  `contract-e2e.mjs`.
