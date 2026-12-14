# Contract v3 variants (scripts/contract-e2e.mjs, CONTRACT-V3)

Each variant is `../base/` + `ok/files/` + its own `files/`. The script plans
the client entries with pledgejs's own `planClientEntries` (the generated
files import `pledgestack/client`, aliased to `lib/client-stub.ts` so the
fixture needs no `node_modules`), writes them with `writeClientEntries`,
writes build policy v2 with `createBuildPolicyV2`, and builds with the real binary. `expected.json`
gives the exit code, the error codes, and optional `config` / `server` /
`extraEntries` for the policy.
