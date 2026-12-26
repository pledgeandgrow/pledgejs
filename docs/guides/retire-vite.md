# Moving off `bundler: 'vite'`

`bundler: 'vite'` is a dev-only fallback. It is supported until
**2027-06-30** (ROADMAP goal 29). `pledge build` already refuses it.
After that date the Vite adapter is removed from `pledgestack` and
PledgePack is the only bundler.

## Migrate

From the project root:

```sh
pledge codemod retire-vite . --dry-run   # list what would change
pledge codemod retire-vite .
pnpm install
```

The `retire-vite` codemod:

- removes `bundler: 'vite'` from `pledge.config.*`, so the default bundler
  (PledgePack) applies;
- removes imports of `pledgestack-bundler-vite` / `@pledgestack/bundler-vite`;
- removes those packages from `package.json` dependencies, if listed.

Other config is left alone, including a `vite` dependency in `package.json`
(the adapter's peer dependency: the `pledgestack` CLI does not ship Vite).
Remove it yourself if nothing else uses it. Running it again changes nothing.

## What changes in dev

`pledge dev` then runs PledgePack's dev server. It loads the same
generated client entries as `pledge build`, with Fast Refresh, the dev
overlay and live diagnostics. You need pledgepack 0.5.0 or newer;
`pledge doctor` checks this. It is installed with `pledgestack`; set
`PLEDGEPACK_BINARY` only to use a build of your own.

Vite plugins have no PledgePack equivalent. If your project used one,
move that step into a script that runs before `pledge dev` / `pledge build`.
