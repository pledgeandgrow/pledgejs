# Diagnostics

Every problem `pledge build` and `pledge dev` report has a code. The dev
overlay links each item to its section here; `pledge build` prints the same
code with a fix hint and, when the position is known, `file:line:column` and
a code frame. An error stops `pledge build` with exit code 3.

In `pledge dev`, pledgepack reruns the policy checks on every save and pushes
the result (`pledge:diagnostics`, CONTRACT-V3 §6), so a violation shows up in
the overlay while you type, not only at build time.

## PP-CAP-001

A module reaches a capability (`net`, `fs`, `env`, `process`, `eval`, `db`)
that is not granted. Grant it in the route with
`export const capabilities = [...]`, or in `pledge.config.ts` under
`capabilities.modules` / `capabilities.packages`. App code has `db`, `env` and
`net` by default (`capabilities.defaultApp`), and nothing under
`security: 'strict'`. Packages get no capability by default: adding a package
that uses the network fails until you grant it.

## PP-SEC-001

A secret marker module (`pledgestack/secret`) is reachable from client code.
Read secrets in server modules, actions or route handlers only.

## PP-SEC-002

Client code reads an environment variable without the `PUBLIC_` prefix. Only
`PUBLIC_*` variables and `NODE_ENV` may reach the browser.

## PP-SEC-003

A secret-looking token (a known key format, an inlined non-public `.env`
value, or a high-entropy literal) is in an emitted client file. Remove it from
client code and rotate the key.

## PP-BND-001

A server-only module (`*.server.ts`, `actions.ts` in `app/`, or one that
imports `pledgestack/server` or `pledgestack/server-only`) is reachable from a
client entry. Call it through a server action or an API route. A page that
needs no script of its own can export `hydration = 'none'`, with sprouts for
the interactive parts.

## PP-BND-002

A client entry imports a module that is only a server entry. Call it through
an action or API route instead.

## PP-BUD-001

A route ships more JavaScript (brotli bytes) than its budget, 100 000 by
default. A warning, and an error under `security: 'strict'`. Split it into
islands, lazy-load heavy widgets, or raise `jsBudgets` deliberately. See
[guides/js-budgets.md](./guides/js-budgets.md).

## PP-CSP-001

An inline script would be emitted while the policy forbids inline scripts.
Move the code into a module file.

## PP-POL-001

The build policy is invalid. This is a framework bug or a hand-edited
`.pledge/build-policy.json`: delete it and rebuild.

## PP-INT-001

An installed package does not match the lockfile. This is a warning. Reinstall from the lockfile
(`pnpm install --frozen-lockfile`) and check the package for tampering.

## PP-ENT-001

A build entry is malformed or its file is missing. Rebuild so PledgeJS
regenerates `.pledge/gen/`.

## Build errors

A module failed to transform (syntax or resolve error). pledgepack's dev
server sends `pledge:error` with the file, line, column and code frame; the
overlay clears when the next save compiles.

## Server errors

A page or route threw on the server. In dev the error page carries the
message, the first stack frame inside your project and its code frame, and
the overlay shows them. Production error pages carry none of this.

## Action errors

A server action threw. In dev the action response carries the location and
code frame and the overlay shows them; production responses say only
"Action failed".

## Hydration errors

The HTML the server rendered differs from the first client render (a value
that depends on time, randomness, `window` or locale; invalid nesting such
as `<div>` inside `<p>`). In dev the overlay shows the component, the server
and client values and the file; React then re-renders that tree on the
client. Render such values in an effect, or pass them from the server.

## Runtime errors

An uncaught error in the browser. pledgepack's HMR client shows it with the
stack.
