# PledgeStack ↔ PledgePack Contract v3

> Created 2026-12-12 for the goals in `pledgejs/ROADMAP-2.md` and
> `pledgepack/ROADMAP-2.md` (101–200). It **extends**
> [CONTRACT.md](CONTRACT.md) (v2): every v2 rule stays in force unless this
> file replaces it. Neither side changes this file alone. If part of it is
> unworkable, implement the closest compatible behaviour and append a dated
> entry to [CONTRACT-NOTES.md](CONTRACT-NOTES.md) naming the repo and the
> section. At the end, each repo copies this file to `docs/CONTRACT-V3.md`
> unchanged.

## 1. Versions

| Item | v2 | v3 (this contract) |
|---|---|---|
| pledgepack package | 0.4.x | **0.5.0** (published; npm is at 0.6.1) |
| Build policy `schema_version` | 1 | **2** (pledgepack 0.5.0 still accepts 1) |
| Route manifest `schema_version` | 2 | **3** (all v2 fields kept) |
| Diagnostics `schema_version` | 1 | **2** (all v1 fields kept) |
| `X-Pledgepack-Schema-Version` dev header | 2 | **3** |

- With a v2 policy pledgepack writes manifest v3, diagnostics v2 and the
  new outputs. With a v1 policy it behaves exactly as 0.5.0 (kept for
  pledgepack's own tests).
- pledgejs writes policy v2, and requires manifest v3 and pledgepack
  ≥ 0.5.0. pledgejs's `MIN_PLEDGEPACK_VERSION` is 0.5.0 and its
  `pledgepack` dependency range is `^0.6.1` (2026-12-27).

## 2. Build policy v2 (input, written by pledgejs)

Policy v1 keys keep their meaning. New and changed keys:

```json
{
  "schema_version": 2,
  "entries": [
    { "id": "runtime",            "kind": "runtime", "file": ".pledge/gen/client/runtime.tsx" },
    { "id": "route:/orders",      "kind": "route",   "file": ".pledge/gen/client/routes/orders.tsx", "routes": ["/orders"] },
    { "id": "island:OrdersTable", "kind": "island",  "file": ".pledge/gen/client/islands/OrdersTable.tsx", "routes": ["/orders"] }
  ],
  "server": {
    "entries": [
      { "id": "server:route:/orders", "file": "app/orders/page.tsx" },
      { "id": "server:api:/api/orders", "file": "app/api/orders/route.ts" },
      { "id": "server:main", "file": ".pledge/gen/server/main.ts" }
    ],
    "target": "node20",
    "externals": { "auto": true, "always": ["sharp", "better-sqlite3"] }
  },
  "js_budgets": { "measure": "brotli", "default": 90000, "routes": { "/orders": 130000 } },
  "csp": { "inline_scripts": "forbid", "trusted_types_policies": ["pledge"], "strict_dynamic": false },
  "secrets": { "markers": ["@pledgestack/secret"], "public_env_prefix": "PUBLIC_", "scan_output": true },
  "integrity": { "node_modules": "warn" },
  "dev": { "live_diagnostics": true, "allowed_hosts": ["localhost", "127.0.0.1"], "fast_refresh": true }
}
```

- **`entries`** replace v1 `client_entries` for v2 policies. pledgejs
  generates every entry file. pledgepack builds one entry chunk per entry,
  plus shared and vendor chunks. Kinds:
  - `runtime`: loaded on every page that has any island or route entry;
  - `route`: route-level hydration for the listed routes;
  - `island`: one interactive component, hydrated on its own.

  A route with no `route` or `island` entry ships **no JS** (PJ-104).
- **`server`**: pledgepack builds these for Node into `<out>/server/`
  (§4). `externals.auto` keeps packages with native addons or install
  scripts external. `always` lists more.
- **`js_budgets.measure`**: `"raw"` (v1 behaviour, the default), `"gzip"`
  or `"brotli"`. Budgets count every chunk a route loads (runtime +
  route + islands + their shared and vendor chunks).
- **`csp.strict_dynamic`**: when true, pledgepack emits a loader that works
  under `'strict-dynamic'` (PP-177) and lists its hash in `csp.script_hashes`.
- **`secrets.scan_output`**: scan every emitted client file for high-entropy
  tokens and known key formats (PP-SEC-003).
- **`integrity.node_modules`**: `"off" | "warn" | "error"` — compare package
  contents with lockfile integrity (PP-INT-001).
- **`dev`**: used by `pledgepack dev` only (§6).

## 3. Diagnostics v2 (output)

The file and exit code 3 are as in v2. Each diagnostic may add:

```json
{ "file": "app/orders/page.tsx", "line": 12, "column": 5,
  "frame": "  11 | …\n> 12 | …\n     |     ^", "package": "left-pad",
  "host": "api.stripe.com", "docs": "PP-CAP-001" }
```

`docs` is the code. pledgejs maps it to its own docs page, and pledgepack
keeps `docs/diagnostics/<code>.md` (PP-198).

New codes:

| Code | Meaning | Severity |
|---|---|---|
| `PP-SEC-003` | A secret-looking token is in an emitted client file | error |
| `PP-INT-001` | A `node_modules` package does not match its lockfile integrity | per `integrity.node_modules` |
| `PP-ENT-001` | Invalid or missing entry in `entries` / `server.entries` | error |
| `PP-BND-002` | A client entry reaches a module that is only in `server.entries` | error |

The package-capability gate (PP-168) uses `PP-CAP-001` with `package` set.

## 4. Route manifest v3 (output)

All v2 fields stay. v3 adds:

```json
{
  "schema_version": 3,
  "pledgepack_version": "0.5.0",
  "entries": {
    "route:/orders": {
      "kind": "route", "file": "client/route-orders.3f9a1c.js",
      "integrity": "sha384-…", "bytes": 48213, "gzip": 15102, "brotli": 13377,
      "imports": ["client/vendor.a1b2c3.js", "client/runtime.d4e5f6.js"],
      "css": ["client/route-orders.77aa11.css"]
    }
  },
  "routes": [
    {
      "path": "/orders",
      "entries": ["runtime", "route:/orders", "island:OrdersTable"],
      "preload": ["client/runtime.d4e5f6.js", "client/vendor.a1b2c3.js", "client/route-orders.3f9a1c.js"],
      "js_transfer": { "raw": 98213, "gzip": 31002, "brotli": 27310 }
    }
  ],
  "server": {
    "entries": { "server:route:/orders": { "file": "server/route-orders.js", "capabilities": ["db", "net:api.stripe.com"] } },
    "externals": ["sharp"]
  },
  "assets": [ { "file": "client/logo.9c8b7a.png", "integrity": "sha384-…", "bytes": 4120, "routes": ["/"] } ],
  "lazy": { "client/chart.5e6f.js": "sha384-…" },
  "licenses_file": "client/LICENSES.txt"
}
```

- `routes[].file`, `client_assets` and `js_bytes` keep their v2 meaning.
  `js_bytes` equals `js_transfer.raw`.
- `preload` is ordered: dependencies come before dependents, and it covers
  every static import of the route's entries.
- `.gz` and `.br` siblings are written for every client file over 1 kB.
- **Output layout:** public files go under `<out>/client/`; server bundles
  and server source maps under `<out>/server/`. pledgejs never serves
  `server/`. Generated HTML stays at the top of `<out>` as in v2.
- `lazy` lists every dynamically imported chunk with its integrity. The
  runtime verifies it before execution (PP-109). The mechanism is
  pledgepack's choice, recorded in CONTRACT-NOTES; any inline import map
  must be hashed into `csp.script_hashes`.
- Capability strings in `capabilities_report` and `server.entries[*]` may
  carry a host qualifier detected from literal URLs (`net:api.stripe.com`,
  PP-167). pledgejs enforces them at run time (PJ-146).
- The signature envelope, canonical JSON and path containment are unchanged.

## 5. HTML

- pledgejs renders the HTML and injects `<link rel=modulepreload>` and
  `<script type=module>` tags from `routes[].preload` and `entries`, with
  `integrity` and `crossorigin` from the manifest. On routes with no entries
  it emits no script tags.
- pledgepack's own HTML emission is used only without a policy (plain
  bundler mode).

## 6. Dev server (`pledgepack dev` with a v2 policy)

- Serves files only from the project root and resolved `node_modules`
  modules. No dotfiles. Refuses requests whose `Host` is not in
  `dev.allowed_hosts`, and HMR WebSocket upgrades whose `Origin` is not.
- HMR messages are JSON on the existing socket. New message types:

  | `type` | Payload |
  |---|---|
  | `pledge:diagnostics` | a diagnostics v2 document (full replacement) |
  | `pledge:update` | `{ "modules": ["app/x.tsx"], "kind": "refresh" \| "reload" \| "css" }` |
  | `pledge:error` | `{ "message", "file", "line", "column", "frame" }` |

- With `dev.fast_refresh`, pledgepack injects the React Refresh runtime and
  registration calls. A module that exports only components updates in
  place; anything else sends `kind: "reload"`.
- With `dev.live_diagnostics`, policy checks rerun on each change, and every
  change in the set of diagnostics is pushed as `pledge:diagnostics`.

## 7. Ownership of paired goals

| Topic | pledgepack | pledgejs | Runtime owner |
|---|---|---|---|
| Served client build, per-route and island entries | PP-101–103, PP-112 | PJ-101–104 | pledgejs generates entries and HTML; pledgepack builds |
| Transfer sizes and budgets | PP-104, PP-106 | PJ-105, PJ-106 | pledgepack measures; pledgejs sets budgets and shows them |
| Preload graph and long-term caching | PP-105, PP-123 | PJ-108, PJ-110 | same split |
| SRI and CSP for everything served | PP-109, PP-110, PP-177 | PJ-107 | pledgepack hashes; pledgejs sends headers |
| Server bundles | PP-113–122 | PJ-109 | pledgepack builds; pledgejs runs |
| Dev server default, Fast Refresh, overlay, live checks | PP-133–139, PP-141–142 | PJ-113, PJ-114, PJ-118, PJ-119 | pledgepack serves and pushes messages; pledgejs proxies and renders the overlay |
| Egress by host | PP-116, PP-167 | PJ-146 | pledgepack detects; pledgejs enforces |
| Package capability gate | PP-168 | PJ-152 | pledgepack checks; pledgejs grants in the policy |
| Secret scan of output | PP-170 | (existing secret checks) | pledgepack |
| Cross-repo CI and golden files | PP-183, PP-196 | (contract-e2e) | both |
| Published version | PP-189, PP-190 | (dependency range) | needs a maintainer |

## 8. Working together while both sides change

> **Status 2026-12-27:** both sides landed the contract; the handoff-binary
> workflow below is retired and `.handoff/` no longer exists.

- **Handoff binary.** pledgepack's agent copies a working debug or release
  build to `C:\Users\pledg\png\pledgestack\.handoff\pledge.exe` whenever a
  contract milestone lands. It also appends a CONTRACT-NOTES entry saying
  which §§ the binary implements. pledgejs tests against that path through
  `PLEDGEPACK_BINARY`.
- **Order.**
  1. pledgepack lands §2 parsing, §3 and §4 (manifest v3 with `entries`,
     `preload` and sizes) first, and publishes a handoff binary.
  2. Then server bundles (§2 `server`, §4 `server`), then §6 dev.
  3. pledgejs can work on non-paired goals until each milestone lands.
- **Golden files (pledgepack):** `tests/fixtures/contract-v3/` holds
  `build-policy-v2.json`, `manifest-v3.json` and `diagnostics-v2.json`
  matching this document. pledgejs copies them byte for byte to
  `packages/bundler-pledgepack/test/fixtures/contract-v3/`.
- **Fixtures and script (pledgejs):**
  - `fixtures/contract-app/` gains variants for zero-JS, islands, a server
    bundle, `PP-SEC-003`, `PP-BND-002` and `PP-ENT-001`.
  - `scripts/contract-e2e.mjs` checks every v3 rule above against the
    handoff binary: preload coverage, sizes matching the files, no JS on a
    zero-JS route, server files never under `client/`, and reproducibility
    with server output included.

## 9. Native route handlers (proposed, not in force)

> **Status:** design proposal, 2026-12-12. Nothing here is in force and no
> schema version changes until both sides accept it in CONTRACT-NOTES. If
> accepted it ships as manifest v4 / policy v3. It replaces the removed
> `server/*.rs` backend and `.psx` (CONTRACT §8), and follows the model of
> Next.js 16.5 `route.go`: native code runs in its own process, never inside
> Node.

### 9.1 Scope

- **In:** HTTP route handlers written in Rust (`route.rs`), and later Zig
  (`route.zig`, phase 3).
- **Out:** pages, layouts, React rendering, server actions and middleware
  stay TypeScript. Native routes are always dynamic: no SSG, ISR or
  `output: 'export'`.
- **No FFI.** Native code never loads into the Node process. A crash, a
  memory bug or a stray read in user native code cannot reach the session
  store, signing keys or other requests.

### 9.2 File convention

```
app/api/orders/route.rs        → /api/orders
app/api/orders/[id]/route.rs   → /api/orders/:id
app/api/reports/route.zig      → /api/reports        (phase 3)
```

- A route directory holds at most one of `route.ts` / `route.rs` /
  `route.zig` (`PP-NAT-001`), and the page/route conflict rules are the same
  as for `route.ts`.
- Sibling `.rs` files in the directory are modules of that route
  (`mod util;`). Shared code lives in the app's native crate (§9.4).
- Handlers are top-level functions named after HTTP methods, using the
  `pledgestack-native` SDK crate:

  ```rust
  use pledgestack_native::{Ctx, Request, Response};

  pub const PERMISSIONS: &[&str] = &["orders:read"];
  pub const MAX_DURATION: u32 = 30; // seconds

  pub async fn GET(req: Request, ctx: Ctx) -> Response {
      let id = ctx.param("id");
      Response::json(&serde_json::json!({ "id": id, "user": ctx.user_id() }))
  }
  ```

- `HEAD` falls back to `GET`, `OPTIONS` answers with `Allow`, any other
  method gets 405 — as in pledgejs's `route.ts`.
- `PERMISSIONS`, `MAX_DURATION` and `CAPABILITIES` (§9.6) are read
  **statically** by pledgepack (parsed with `syn`, never executed) and copied
  into the manifest. A non-literal value is `PP-NAT-002`. A file with no
  method function is `PP-NAT-003`.

### 9.3 Build (pledgepack owns)

- pledgepack generates a Cargo package under `.pledge/gen/native/`: one
  binary, `pledge-native`, whose `main.rs` includes every `route.rs` as a
  module (`#[allow(non_snake_case)]`) and registers a route table. Like
  `next build`, all native routes link into **one executable**.
- Built with `cargo build --release --locked`, output to
  `<out>/server/native/pledge-native[.exe]`. It is never under `client/`.
- Target: the build host only. Cross-targets come later and are recorded in
  CONTRACT-NOTES when added.
- Toolchain: Rust stable is needed for `pledge dev` and `pledge build`, but
  not to run the build. An app with no native routes needs no toolchain. A
  missing toolchain when native routes exist is `PP-NAT-004`. Compiler
  errors are `PP-NAT-005`, with `file`, `line`, `column` and `frame` from
  rustc's JSON output.
- Policy checks apply to the native crate too: `cargo metadata` feeds the
  package-capability gate (PP-168), and `cargo` lockfile checksums feed
  `integrity` (PP-INT-001).

### 9.4 Dependencies

- Optional `native/Cargo.toml` at the app root: a library crate for shared
  code and third-party crates. The generated binary depends on it by path,
  so route files can `use app_native::…`. Its `Cargo.lock` is the one
  `--locked` honours.
- `pledgestack-native` (SDK) is versioned with pledgejs and pinned by the
  generated `Cargo.toml`. pledgejs owns its API. pledgepack only depends on
  its route-table entry point.

### 9.5 Manifest v4 additions (output)

```json
{
  "native": {
    "binary": "server/native/pledge-native",
    "integrity": "sha384-…",
    "target": "x86_64-pc-windows-msvc",
    "sdk_version": "0.1.0",
    "routes": [
      { "path": "/api/orders/:id", "file": "app/api/orders/[id]/route.rs",
        "lang": "rust", "methods": ["GET"], "params": ["id"],
        "permissions": ["orders:read"], "max_duration": 30,
        "capabilities": ["db", "net:api.stripe.com"] }
    ]
  }
}
```

The manifest `backend` list stays empty and is not reused, so older
validators keep working. The signature envelope covers `native` and the
binary's `integrity`.

### 9.6 Runtime (pledgejs owns)

Unlike Next.js, where the Go server owns the port, **Node stays the front
door**, because the security pipeline lives there.

1. Node receives the request and runs `middleware.ts`, CSRF, rate limits,
   session auth and the route's `PERMISSIONS`, as for `route.ts`.
2. It forwards to `pledge-native` over a Unix socket or Windows named pipe.
   The native process binds no TCP port.
3. Forwarded requests carry `X-Pledge-Ctx`: user id, roles, request id and
   route params, MAC'd with a per-boot key handed to the child on stdin. The
   SDK verifies it and exposes it as `Ctx`. The session cookie and
   `Authorization` header are stripped: native code sees who the user is,
   never their credentials.
4. Node streams the response back and applies CSP and security headers,
   the body-size limit and `MAX_DURATION`.

Process management:

- `pledge start` verifies the binary's `integrity` against the manifest
  before spawning it, then starts one child at boot.
- The child gets an environment allowlist: `PUBLIC_*`, plus secrets the
  route tree declares.
- On a crash, in-flight requests get 502, and Node restarts the child with
  backoff and logs the exit.
- `CAPABILITIES` are declared and reported in the security panel. Enforcing
  egress for native code needs an OS sandbox (Linux Landlock/seccomp,
  Windows job objects). That is phase 4; until then the panel shows native
  capabilities as "declared, not enforced".

### 9.7 Dev

- pledgepack watches `route.rs`, its siblings and `native/`, and rebuilds
  with cargo's incremental cache. It pushes `pledge:error` on failure and
  `pledge:update` `{ "kind": "reload" }` on success.
- pledgejs restarts the child after each successful rebuild.

### 9.8 Phases

| Phase | pledgepack | pledgejs |
|---|---|---|
| 1 | Discover `route.rs`, static config, `PP-NAT-*`, generated crate, build, manifest v4 `native` | SDK crate, child process, `X-Pledge-Ctx`, forwarding, permissions, restart |
| 2 | Dev rebuild and watch, rustc diagnostics in the overlay | Dev restart, security panel rows |
| 3 | `route.zig`: Zig handlers compiled to a static lib and linked into the same binary through the C ABI (as `native-sys`) | Zig SDK (`pledgestack_native.zig`) |
| 4 | Report capabilities from `cargo metadata` | OS sandbox for the child; enforce egress |

### 9.9 Open questions

- Should handlers be `async` only, or may a sync `fn` be accepted and run on
  a blocking pool?
- One process, or a pool sized to cores, for CPU-heavy routes?
- Do native routes need streaming request bodies in phase 1, or only
  buffered ones up to the body limit?
- Is `PERMISSIONS` enough, or do native routes also need the TS-side input
  validation schemas (and if so, does pledgejs validate before forwarding)?
