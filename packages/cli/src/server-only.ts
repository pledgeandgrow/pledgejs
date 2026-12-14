/**
 * server-only — Throw when imported by client-side code.
 *
 * Public specifier: `import 'pledgestack/server-only'`. The module throws at
 * evaluation time, so a client bundle that smuggles it in fails loudly the
 * moment the chunk executes — the same marker as
 * `pledgestack-server/server-only`, kept self-contained so this entry never
 * needs the rest of the server runtime.
 */
throw new Error(
  "This module cannot be imported from a Client Component module. " +
  "It should only be used from a Server Component or Route Handler."
);
