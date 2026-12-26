# The compliance report (`pledge report`)

**Status:** built, December 2026. All six steps of the plan are done, in `packages/cli/src/commands/`:

- `pledge report access`: `access-inventory.ts`;
- `pledge report`, the terminal summary and `--strict`: `compliance-report.ts`;
- `report.md` and `report.html`, with the report digest on the sign-off block: `compliance-report-render.ts`;
- `--diff <ref>` with the pull-request comment: `compliance-report-diff.ts`;
- `--against <signed report.json>`, `pledge report attest` and `pledge report verify`: `attestation.ts`.

This page keeps the reasoning. Where a section below was designed wider than what is built, it says so. How to use the report: [security.md](../security.md#the-compliance-report).

## The idea

A security reviewer or a data protection officer (DPO) asks the same questions about every app:

- Who can do what? Is every write behind a permission?
- What personal data is stored, why, for how long, and where can it go?
- What does the app talk to, and what can its dependencies do?
- Which security rules hold, and where are the exceptions?
- Is the deployed build the one that was reviewed?

Today, teams answer these with spreadsheets and interviews, and the answers drift from the code the day they are written. PledgeJS already *enforces* most of the answers: permissions are part of an action's definition, PII and retention are part of the schema, egress is an allowlist, escape hatches need a `// SAFETY:` reason. So the framework can *print* the answers, generated from the code, at every build.

`pledge report` turns that into one document a reviewer can read and sign. No other framework can produce it, because no other framework knows these facts.

**Headline:** *if it compiles, here is the audit.*

## What it looks like

```
$ pledge report

  PledgeJS compliance report: acme-ops 2.3.1 (commit 4f1c2e9)

  Access control  41 actions, 38 route methods, 22 pages  ✓ every write has a guard
  Personal data   12 personal fields in 5 tables          ⚠ 1 field without a retention period
  Data flows      PII can reach email, exports            ✓ every flow protected or expected
  Network         4 outbound hosts                        ✓ egress enforced: the list is complete
  Dependencies    212 packages and modules                ⚠ 1 capability change since the lock
  Security rules  pledgestack 0.6.0                       – qualified by the framework release
  Exceptions      3 escape hatches                        ✓ all justified
  Runtime         security profile strict, CSP enforced   ✓ every default protection on
  Build           built 2026-12-15 09:12 UTC              – not compared: run `pledge verify`
```

The errors and warnings follow the summary; the full report is in `.pledge/report/` (`report.json`, `report.md`, `report.html`). With `--strict` (for CI), a warning is a failure.

## The sections

### 1. Access control (`pledge report access`)

Every server action, query, API route and page, with how it is protected. As designed:

| Entry | Kind | Permission | Tenant-scoped | CSRF | Rate limit | Audited |
|---|---|---|---|---|---|---|
| `orders.refund` | action | `orders.refund` | yes | yes | 100/min | yes |
| `orders.create` | action | `orders.create` | yes | yes | 100/min | yes |
| `POST /api/webhooks/stripe` | route | none, signature-checked | no | exempt (webhook) | 60/min | no |
| `/admin/*` | pages | middleware: `admin` role | yes | n/a | 100/min | n/a |

Plus the role matrix from `definePermissions`, inverted so a reviewer reads it per role:

```
support   can: orders.read, orders.refund
viewer    can: orders.read
admin     can: everything (*)
```

As built, each entry shows the permission, the sign-in or signature check found in its code, the middleware that covers it, tenant scoping, audit, and the evidence for each. CSRF and rate limiting are reported once for the app, not per entry.

Findings: a write with no guard, an action that declares no permission, a permission no role grants or nothing requires, a role granting `*`, `csrf: false` (for the app or one route), `audit: false`. A write that is open on purpose says so in a `// PUBLIC: <reason>` comment.

### 2. Personal data (`pledge privacy`)

Every field marked `.pii()`: table, field, purposes, retention and encryption. The legal basis and crypto-shredding shown here were designed but are not in the report:

```
customers.email      purposes: billing, support (contract)   keep 3 years   encrypted   shreddable
customers.phone      purposes: support (consent)             keep 1 year    encrypted   shreddable
orders.ship_address  purposes: billing (contract)            ⚠ no retention set
```

Also: GPC honoured or not, full IP logging on or off, analytics configured or not. The data subject request (DSAR) endpoints and what an export contains are not in the report.

### 3. Data flows (`pii-flow.ts`)

[data-flow-guarantees.md](data-flow-guarantees.md) designs the enforced version (not built): purposes that allow sinks, and a build that fails on any other flow.

Where each PII field *can* go: logs, analytics, email, exports, the audit log, outbound requests. It is a static, conservative analysis ("can reach", not "did reach").

```
customers.email  →  email (receipt.ts:14), export (dsar.ts)
customers.phone  →  export (dsar.ts)
```

### 4. Network (privacy manifest hosts, `docs/network.md`)

Every host the app may contact, from `net:<host>` capabilities and `egress.allow`, with whether egress is enforced at run time (which makes the list complete).

### 5. Dependencies (`pledge audit capabilities`)

What each dependency can do (`fs`, `net:<host>`, `env`, `process`, …) and what changed against the committed `pledge-capabilities.lock.json`. The SBOM and the vulnerability statements (VEX) are files of their own, not part of the report.

### 6. Security rules (`pledge qualify`)

One row per exploit class from `docs/security.md`, with the tests that prove it and their result. Missing or failing rules are findings. This runs in the framework repository only; in an app the section names the framework version and is skipped.

### 7. Exceptions (`pledge audit`)

Every escape hatch (`unsafeHtml`, raw SQL, relaxed CSP, granted capabilities, security opt-outs in the config) with its `// SAFETY:` reason and location. An unjustified one is a finding.

### 8. Runtime posture

The settings that matter on the day: security profile, CSP mode, CSRF, rate limiting, brute-force protection, egress, Node's permission model, `siteUrl`, and every opt-out in the config. Designed but not in the report: recent CSP violations (`pledge doctor` shows them), the permission-model paths and seccomp filter, session secret strength, `/metrics` protection and trusted proxies.

### 9. Build integrity

When the last build was made. The proofs are commands of their own: `pledge verify` rebuilds and compares byte for byte, `pledge report attest` ties the report to the build and the commit, and `pledge report verify <dir>` or `--url <site>` checks a deployed copy.

## Outputs

- **Terminal summary**, as above.
- **`report.html`**: a static page for humans: one section per heading, findings first, nothing loaded from the network. This is the file a reviewer opens and signs.
- **`report.md`**: the same content for a pull request or a wiki.
- **`report.json`**: versioned schema (`pledge-report/v1`) for tools, dashboards and diffing.
- **`--diff <git ref>`**: only what changed: a new action without a permission, a new PII field, a new outbound host, a dependency gaining `net`. This is what a pull-request check posts as a comment.
- **`--sarif <file>`**: the findings for code scanning.
- **`pledge report access --openapi <file>`**: the attack surface as OpenAPI 3.1, for security scanners.
- **Attestation**: the JSON's hash, recorded with the build. A reviewer signs that hash, so a later report (`--against`) shows whether anything moved since sign-off.

## In CI

```
pledge report --strict              # fail on any warning
pledge report --diff origin/main    # comment on the PR with what changed
```

The diff is the point: reviewers stop re-reading the whole app and review only the security-relevant delta of each change.

## Sources

| Section | Data comes from |
|---|---|
| Access control | action definitions (`action()` in `pledgestack/kit`), route files, layouts, `middleware.ts` matchers, `definePermissions`, CSRF and rate-limit config |
| Personal data | `buildPrivacyManifest` (`privacy-manifest.ts`) |
| Data flows | `pii-flow.ts`, through the privacy manifest |
| Network | `privacy-manifest.ts`, `egress.allow`, `net:` capabilities |
| Dependencies | `capability-diff.ts`, PledgePack `capabilities_report` |
| Security rules | `qualify.ts`, `docs/security.md` |
| Exceptions | `audit.ts` (`ESCAPE_HATCH_PATTERNS`), `listSecurityOptOuts` |
| Runtime posture | `pledge.config`, `listSecurityOptOuts` |
| Build integrity | `.pledge/`; `attestation.ts` and `verify.ts` for the proofs |

## Plan (all done)

1. **Access-control inventory**, the one piece that was missing: static analysis of action definitions, route files and middleware matchers, with tests on the dashboard starter. It is also useful alone (`pledge report access`).
2. **`report.json` schema v1**, assembled from the existing commands' data; each keeps working on its own.
3. **Terminal summary and `--strict`.**
4. **HTML and Markdown renderers.**
5. **`--diff <ref>`** and the pull-request comment.
6. **Attestation**: hash recorded with the build, `--against` for a signed report, `pledge report verify` for the deployed copy.

## Not in scope

- It is evidence, not certification: it does not make an app GDPR- or SOC 2-compliant on its own; it gives the assessor the facts those assessments ask for.
- No runtime telemetry: everything comes from the code and the build, nothing is sent anywhere.
