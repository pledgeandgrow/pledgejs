# Data-flow guarantees (`pledge check flows`)

**Status:** design, December 2026. Nothing below is built yet: there is no `pledge check` command, no `privacy.flows` setting and no `reveal(value, purpose)`. It builds on four things that are: the `pii()` box (`packages/shared/src/pii.ts`), `Secret` (`pledgestack/secret`), the PII flow report (`packages/cli/src/commands/pii-flow.ts`), and the compliance report ([compliance-report.md](compliance-report.md)).

## The promise

> **Personal data and secrets go only where your schema says they may. If they could go anywhere else, the build fails.**

Every framework can redact a log line. None can tell you, before deploy, that no code path sends a customer's email address to an analytics endpoint, a log, a third-party API or the browser of someone who should not see it. PledgeJS can, because it owns all four pieces this needs: the schema (which fields are personal data and what they are for), the server (every sink: logger, audit log, mailer, `fetch` behind the egress allowlist), the renderer (what reaches the browser) and the bundler (the whole app's module graph).

The compliance report already *describes* where data can go. This design makes the framework *enforce* it, and changes the report's data-flow section from "can reach" to "reaches, here, for this declared purpose".

## Where we are, and why it is not enough

| Piece | What it does | The gap |
|---|---|---|
| `f.…().pii().purpose('billing')` | Marks a schema field as personal data with its purposes. | Metadata only: a row read from the repository carries plain strings, so nothing at run time knows `row.email` is personal data. |
| `pii(value)` box | Renders as `[PII]` in logs, JSON and the audit log; `revealPii()` unwraps. | Only protects values the app wraps by hand. `revealPii()` takes no purpose, so the unwrap points say nothing. |
| `Secret` | Refuses to stringify; refused in sprout props. | Same shape, separate rules. |
| `pii-flow.ts` | Lists sink calls in modules that import a PII schema. | Regex per module. False alarms (any `console.log` in a file that imports `Customer`) and misses (data passed through a helper in another module, a `fetch` wrapper, a dependency). A reviewer cannot trust either list. |
| Egress allowlist | Blocks hosts not on the list at run time. | Knows *where* a request goes, not *what* it carries. |

So the report is honest ("can reach") but weak: it cannot fail a build without crying wolf, and it cannot prove a negative.

## The design in one paragraph

Personal data is **boxed from the moment it leaves the database** and can only be unboxed **for a declared purpose**. Each purpose allows a set of **sinks**. A static check follows every unboxed value from the point where it is revealed to every place it ends up, and fails the build when it reaches a sink its purpose does not allow, or code it cannot see. Run-time checks back the static ones, so a path the analysis misses still cannot leak in clear.

## 1. Boxed at the source

Repositories (`createRepository`, `loadTable`, the query helpers) return `.pii()` fields as `Pii<T>` boxes, typed as such:

```ts
const Customer = defineSchema('customers', {
  id: f.id(),
  name: f.text().pii().purpose('support', 'billing'),
  email: f.email().pii().purpose('billing', 'account'),
  plan: f.enum(['free', 'pro']),
});

const c = await customers.get(id);
c.plan;   // 'free' | 'pro'
c.email;  // Pii<string, 'billing' | 'account'>
`${c.email}`;         // "[PII]" at run time; a type error with the lint rule
logger.info({ c });   // logs email: "[PII]", as today
```

The purpose union is part of the type, so the compiler knows which purposes a value may be revealed for.

## 2. Revealed only for a purpose

There is one way out of a box, and it names the purpose:

```ts
const to = reveal(c.email, 'billing');                 // string
await mailer.email({ to, template: 'receipt' });
```

For whole rows, the query is the reveal point, which keeps pages readable:

```ts
const rows = await customers.list({ reveal: { name: 'support', email: 'account' } });
rows[0].email; // string, revealed for 'account'
```

`reveal(v, 'marketing')` on a field without that purpose is a **type error**. `revealPii()` stays for framework internals and is flagged by the lint rule in app code.

## 3. Purposes allow sinks

The app declares, once, what each purpose may do. Hosts on the egress allowlist get purposes too, so the network sink is per host:

```ts
// pledge.config.ts
privacy: {
  flows: 'enforce',
  purposes: {
    billing: { sinks: ['email', 'network:api.stripe.com', 'export'] },
    account: { sinks: ['email', 'browser:self'] },
    support: { sinks: ['browser:role:support', 'audit'] },
  },
},
egress: { allow: ['api.stripe.com', 'hooks.slack.com'] },
```

The sinks the check knows:

| Sink | Calls | Default |
|---|---|---|
| `log` | framework `logger.*`, `console.*` | never allowed in clear |
| `audit` | `audit: {…}`, `auditLog.record` | stores `[PII]`; clear needs the sink |
| `email` | `mailer.email/send`, `sendMail` | needs the sink |
| `network:<host>` | `fetch`, `createThirdPartySender`, SDK clients marked as network | needs the sink for that host; unknown host is an error |
| `analytics` | `createThirdPartySender` (consent-gated), `sendBeacon`, `gtag` | needs the sink and consent |
| `export` | `csvResponse`, `exportRows`, DSAR collectors | needs the sink |
| `browser:self` | page/sprout props, route responses, where the value belongs to the signed-in user | needs the sink and an ownership check the analysis can see (`ownerColumn`, `where: { id: session.userId }`) |
| `browser:role:<r>` | same, for other people's data | needs the sink and a `requirePermission`/`<Can>` on the path with that role |
| `storage` | writes back to the database | always allowed (it is where the data lives) |
| `dependency:<pkg>` | a revealed value passed into a package | error unless listed: the analysis cannot see inside |

Secrets use the same machinery with one built-in purpose per `secretFromEnv` name: a secret may reach only the network host it authenticates against (`network:api.stripe.com`) and nothing else, which turns today's "refused in sprout props" into a whole-app rule.

## 4. The static check

`pledge check flows`, also run by `pledge build` when `privacy.flows` is `'enforce'`.

- **Engine:** the TypeScript compiler API (already a dependency of the CLI), over the app's own modules as pledgepack's module graph lists them. Using the checker, not regexes, is the point: types say which values are boxed, which are revealed strings and what a call's target is.
- **Sources:** every `reveal()` call and `reveal:` query option. Each produces a value tagged with (field, purpose).
- **Propagation:** through assignments, destructuring, object and array literals, template strings, returns, and arguments to the app's own functions, using per-function summaries ("argument 1 reaches `email`") so a helper in another module is followed, not guessed. Summaries are cached per module hash, so a rebuild re-analyses only changed files.
- **Sinks:** the table above, matched by resolved symbol (the `mailer` imported from `pledgestack/kit`, not any object with an `email` method).
- **Unknowns are errors, not silence.** A tagged value that reaches `any`, a dynamic call, `eval`, a dependency, or a function the analysis cannot resolve is a finding: *"`customers.email` (billing) reaches code the check cannot see: `vendor.track(…)` at `app/lib/crm.ts:31`"*. This is what makes "no finding" mean something.
- **Escape hatch:** `reveal(v, 'billing', { sink: 'network:crm.example.com', reason: '…' })` with a `// SAFETY:` comment. It passes the check and is listed in the report's Exceptions section, like every other escape hatch.

Each finding names the field, the purpose, the path (reveal → … → sink, with file and line at each step) and the rule broken.

## 5. Run-time backstop

The analysis can be fooled (reflection, data smuggled through a cache), so the boxes keep working at run time:

- Sinks refuse boxed values in clear: the logger and audit log write `[PII]` (as today), the mailer and `fetch` (through the egress hook) refuse a request whose body or URL stringifies a box, and the renderers refuse boxes in props.
- In dev and test, `reveal()` records (field, purpose, call site) and the egress hook records which revealed values went to which host. A mismatch with the static result logs a warning that names the path the analysis missed; the test suite of the framework fails on any such miss in its fixtures.

## 6. In the compliance report

The data-flows section switches to the new result when `privacy.flows` is set:

```
Data flows     PII revealed at 9 places        ✓ every flow matches a declared purpose
  customers.email  billing → email (app/orders/actions.ts:42), network:api.stripe.com (app/lib/billing.ts:18)
                   account → browser:self (app/settings/page.tsx:12)
  customers.name   support → browser:role:support (app/admin/customers/page.tsx:20)
```

`--diff origin/main` then shows exactly the privacy-relevant change of a pull request: a new reveal, a new purpose, a new sink. That is the line a DPO signs.

## Migration

Boxing rows changes types, so this is opt-in until 1.0:

- `privacy.flows: 'off'` (default today): nothing changes; the report keeps the current "can reach" list.
- `'warn'`: rows are boxed, the check runs and reports, the build passes.
- `'enforce'`: findings fail the build. The starters and the tutorial use this.
- `pledge migrate flows` rewrites the common patterns: field reads that end in JSX or props get a `reveal:` option on the query that loaded them, with the purpose taken from the field's single purpose when there is one, and a `TODO(purpose)` when there are several.

## Plan

1. **Boxed rows behind `privacy.flows`**, with `Pii<T, Purposes>` types and `reveal()`; renderers and mailer refuse boxes. Tests: kit repository, starters in `'warn'`.
2. **Purposes → sinks config** and the sink table, including per-host egress purposes and secrets.
3. **The checker:** sources, propagation inside one function, sinks by symbol. Fixture apps that leak in each way the table lists, and one that leaks nothing.
4. **Cross-module summaries and caching**, so helpers are followed; budget: under 2 s on the starters, under 10 s on a 500-module app, incremental after that.
5. **Unknowns as errors, the escape hatch, the report section and `--diff`.**
6. **`'enforce'` in starters and the tutorial**, `pledge migrate flows`, the run-time mismatch log.

Steps 1 to 3 already catch the common leaks (a revealed email in a log, a customer name in an analytics call). Steps 4 and 5 are what make the promise true rather than likely.

## Not in scope

- Proving what code outside the app does: a dependency that receives a revealed value is a declared sink, not analysed code.
- Side channels (timing, error messages that echo input beyond what `scrubError` handles).
- Data that never passes through a schema field (a free-text note where someone typed a phone number). The scrubber still catches the common shapes at run time.
- Certification: this is evidence for an assessment, as the compliance report is.

## Open questions

- **`browser:self` ownership:** how much of the ownership check can the analysis see reliably? Repository scoping (`ownerColumn`, `tenantScope`) is easy; hand-written `where` clauses may need an explicit `assertOwner(row, session)` the checker recognises.
- **Purpose granularity:** are field-level purposes enough, or do some apps need a purpose per action (`orders.refund` may reveal `email` for `billing` but `orders.export` may not)?
- **Server Components and React pages:** the html renderer is easy to check (props are plain data). React Server Components pass values through component trees; the propagation rules for JSX need a fixture set of their own.
