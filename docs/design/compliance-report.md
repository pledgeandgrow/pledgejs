# The compliance report (`pledge report`)

**Status:** design sketch, December 2026. Steps 1 to 3 are done: `pledge report access` (`packages/cli/src/commands/access-inventory.ts`), and `pledge report` assembling every section into `pledge-report/v1` with the terminal summary and `--strict` (`compliance-report.ts`), and `report.md` / `report.html` with the report digest on the sign-off block (`compliance-report-render.ts`), and `--diff <ref>` with the pull-request comment (`compliance-report-diff.ts`), and attestation: `--against <signed report.json>`, `pledge report attest` and `pledge report verify <dir>` (`attestation.ts`). All six steps are done.

## The idea

A security reviewer or a data protection officer (DPO) asks the same questions about every app:

- Who can do what? Is every write behind a permission?
- What personal data is stored, why, for how long, and where can it go?
- What does the app talk to, and what can its dependencies do?
- Which security rules hold, and where are the exceptions?
- Is the deployed build the one that was reviewed?

Today, teams answer these with spreadsheets and interviews, and the answers drift from the code the day they are written. PledgeStack already *enforces* most of the answers: permissions are part of an action's definition, PII and retention are part of the schema, egress is an allowlist, escape hatches need a `// SAFETY:` reason. So the framework can *print* the answers, generated from the code, at every build.

`pledge report` turns that into one document a reviewer can read and sign. No other framework can produce it, because no other framework knows these facts.

**Headline:** *if it compiles, here is the audit.*

## What it looks like

```
$ pledge report

  PledgeStack compliance report: acme-ops 2.3.1 (commit 4f1c2e9, build 2026-12-15)

  Access control     41 actions, 38 routes          ✓ every write has a permission
  Personal data      12 PII fields in 5 tables      ⚠ 1 field without a retention period
  Data flows         PII reaches 2 sinks            ✓ none reach logs or analytics
  Network            4 outbound hosts               ✓ egress enforced
  Dependencies       212 packages                   ⚠ 1 new capability since v2.3.0
  Security rules     58 rules                       ✓ 58 pass
  Exceptions         3 escape hatches               ✓ all justified
  Build              reproducible                   ✓ matches the deployed build

  2 warnings. Full report: .pledge/report/index.html (also report.json, report.md)
```

Every warning links to the section that explains it. With `--strict` (for CI), a warning is a failure.

## The sections

### 1. Access control (new)

The one part that does not exist yet. Every server action, API route and page, with how it is protected:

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

Findings: a write with no permission, a route outside every middleware matcher, a permission no role grants, a role granting `*`.

### 2. Personal data (exists: `pledge privacy`)

Every field marked `.pii()` or `.encrypted()`: table, field, purposes, legal basis, retention, encryption, and whether crypto-shredding covers it.

```
customers.email      purposes: billing, support (contract)   keep 3 years   encrypted   shreddable
customers.phone      purposes: support (consent)             keep 1 year    encrypted   shreddable
orders.ship_address  purposes: billing (contract)            ⚠ no retention set
```

Also: GPC honoured or not, IP logging on or off, analytics provider, the data subject request (DSAR) endpoints and what an export contains.

### 3. Data flows (exists: `pledge qualify` PII flow)

[data-flow-guarantees.md](data-flow-guarantees.md) designs the enforced version: purposes that allow sinks, and a build that fails on any other flow.

Where each PII field *can* go: logs, analytics, email, exports, the audit log, outbound requests. It is a static, conservative analysis ("can reach", not "did reach").

```
customers.email  →  email (receipt.ts:14), export (dsar.ts)
customers.phone  →  export (dsar.ts)
```

### 4. Network (exists: privacy manifest hosts, `docs/network.md`)

Every host the app may contact, from `net:<host>` capabilities and `egress.allow`, with whether egress is enforced at run time (which makes the list complete).

### 5. Dependencies (exists: `pledge audit capabilities`, SBOM, VEX)

What each dependency can do (`fs`, `net:<host>`, `env`, `process`, …), what changed since the last release, the SBOM, and the vulnerability statements (VEX): which known CVEs do not affect the app, and why.

### 6. Security rules (exists: `pledge qualify`)

One row per exploit class from `docs/security.md`, with the tests that prove it and their result. Missing or failing rules are findings.

### 7. Exceptions (exists: `pledge audit`)

Every escape hatch (`unsafeHtml`, raw SQL, relaxed CSP, granted capabilities, security opt-outs in the config) with its `// SAFETY:` reason and location. An unjustified one is a finding.

### 8. Runtime posture (partly exists)

The settings that matter on the day: CSP mode and recent violation reports (`csp-reports.json`), the Node permission-model paths and seccomp filter used by `pledge start`, session secret strength, `siteUrl`, `/metrics` protection, trusted proxies.

### 9. Build integrity (exists: `pledge verify`)

The commit, the build hash, whether the build is reproducible, and (with `--against <url or dir>`) whether the deployed build is byte-identical to this one.

## Outputs

- **Terminal summary**, as above.
- **`report.html`**: a static page for humans: one section per heading, findings first, nothing loaded from the network. This is the file a reviewer opens and signs.
- **`report.md`**: the same content for a pull request or a wiki.
- **`report.json`**: versioned schema (`pledge-report/v1`) for tools, dashboards and diffing.
- **`--diff <git ref>`**: only what changed: a new action without a permission, a new PII field, a new outbound host, a dependency gaining `net`. This is what a pull-request check posts as a comment.
- **Attestation**: the JSON's hash, recorded with the build. A reviewer signs that hash, so a later report shows whether anything moved since sign-off.

## In CI

```
pledge report --strict              # fail on any warning
pledge report --diff origin/main    # comment on the PR with what changed
```

The diff is the point: reviewers stop re-reading the whole app and review only the security-relevant delta of each change.

## Sources

| Section | Data comes from | State |
|---|---|---|
| Access control | action definitions (`action()` in `pledgestack/kit`), route files, layouts, `middleware.ts` matchers, `definePermissions`, CSRF and rate-limit config | done: `pledge report access` |
| Personal data | `purposeSummary`, `fieldRetentionSummary`, `unboundPiiFields` (kit), `pledge privacy` | exists |
| Data flows | `cli/src/commands/pii-flow.ts` | exists |
| Network | `privacy-manifest.ts`, `egress.allow`, `docs/network.md` | exists |
| Dependencies | `capability-diff.ts`, PledgePack `capabilities_report`, SBOM, `writeVex` | exists |
| Security rules | `qualify.ts`, `docs/security.md` | exists |
| Exceptions | `audit.ts` (`ESCAPE_HATCH_PATTERNS`, `listSecurityOptOuts`) | exists |
| Runtime posture | config, `readCspReportSummary`, `dependencyReadPaths`, seccomp filter | partly: needs collecting in one place |
| Build integrity | `verify.ts`, PledgePack `verify-dist` | exists |

## Plan

1. **Access-control inventory**, the one missing piece: static analysis of action definitions, route files and middleware matchers, with tests on the dashboard starter. It is also useful alone (`pledge report access`).
2. **`report.json` schema v1**, assembled from the existing commands' data; each keeps working on its own.
3. **Terminal summary and `--strict`.**
4. **HTML and Markdown renderers.**
5. **`--diff <ref>`** and the pull-request comment.
6. **Attestation**: hash recorded with the build, `--against` for the deployed copy.

Steps 1 to 3 already give a CI gate and a selling point; 4 to 6 make it the document companies hand to their auditors.

## Not in scope

- It is evidence, not certification: it does not make an app GDPR- or SOC 2-compliant on its own; it gives the assessor the facts those assessments ask for.
- No runtime telemetry: everything comes from the code and the build, nothing is sent anywhere.
