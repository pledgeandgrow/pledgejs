# Security Policy

## Reporting a vulnerability

**Do not open a public GitHub issue for a security vulnerability.**

Report vulnerabilities privately to the maintainers at:

- **security@pledgeandgrow.dev**

Include: affected version(s), a description of the issue, reproduction steps
or a proof of concept, and your assessment of impact. We aim to acknowledge
reports within 72 hours and to ship a fix or publish a mitigation within 30
days for confirmed vulnerabilities, coordinated with the reporter.

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.2.x   | ✅        |
| < 0.2   | ❌        |

The framework is pre-1.0: security fixes land on the latest 0.x line only.

## Security posture

PledgeStack is built as a secure-by-default framework. Highlights:

- Security headers, CSP, same-origin CSRF checks, brute-force protection,
  and request-body limits are **on by default**, not opt-in.
- `security: 'strict'` in `pledge.config.ts` turns explicit weakening of any
  protection into a hard config error and closes the Vite-build escape
  hatch — see `docs/security.md`.
- The `pledgestack-auth` package provides scrypt password hashing, TOTP,
  WebAuthn, OAuth/PKCE, JWT (ES256/JWKS), SAML, RBAC/ABAC, API keys, session
  management with optional server-side revocation and key rotation, CSRF,
  SSRF/XSS/path-traversal/prototype-pollution guards, rate limiting, and
  audit logging.
- The production bundler (`pledgepack`) is a Rust binary distributed with
  SHA-256 sidecars verified fail-closed at install time, Sigstore/cosign
  keyless signatures, and npm `--provenance` publishing.
- `pledge build` runs a supply-chain scan (secret-pattern + license audit);
  `supplyChain: 'strict'` fails the build on findings.

## Exploit classes

Each exploit class below has a row (same ID) in the exploit-class table in
[`docs/security.md`](docs/security.md#8-exploit-class-table) naming the
mechanism, the tests that must fail if it regresses, and its status. CI
(`scripts/check-exploit-table.mjs`) fails if this list and the table
disagree.

- `xss` — cross-site scripting
- `sql-injection` — SQL injection
- `open-redirect` — open redirect
- `path-traversal` — path traversal
- `csrf` — cross-site request forgery
- `secret-leak` — secret leak to the client
- `unvalidated-input` — unvalidated request input
- `supply-chain` — supply-chain module abuse
- `ssrf` — server-side request forgery
- `dns-rebinding` — DNS rebinding
- `brute-force` — brute force
- `tenant-leak` — tenant data leak

## Threat model and cryptographic policy

See [`docs/security.md`](docs/security.md) for the framework threat model,
the list of primitives implemented in-house (and the policy governing them),
and the residual-risk register in [`docs/status/STATUS.md`](docs/status/STATUS.md#known-limitations) (generated from ROADMAP.md).

## Scope notes

- The `pledgepack` native binary is fetched from GitHub Releases by its
  postinstall. The installer verifies the `.sha256` sidecar (fail-closed;
  `PLEDGE_SKIP_CHECKSUM=1` is an explicit, documented opt-out) and verifies
  the cosign signature when `cosign` is installed — set
  `PLEDGE_REQUIRE_SIGNATURE=1` to make missing signature verification a
  hard failure. Releases also ship a CycloneDX SBOM (`sbom.cdx.json`).
- `/.well-known/` is intentionally public — `security.txt` and ACME
  challenges are served from `public/.well-known/`. All other dot-paths are
  blocked.
- SAML verification implements a practical subset of exclusive C14N and is
  fail-closed; for highest-assurance SSO we recommend a dedicated,
  externally audited XML-DSig library (see `docs/status/STATUS.md`, known limitations).
