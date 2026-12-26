# Contributing to PledgeJS

Thank you for helping. Bug reports, documentation fixes and code are all welcome.

- **Found a security problem?** Do not open an issue. Follow [SECURITY.md](SECURITY.md).
- **Found a bug or miss something?** [Open an issue](https://github.com/pledgeandgrow/pledgejs/issues/new/choose).
- **Want to build something big?** Open an issue first, so we can agree on the idea before you spend time on it.

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

You need [Node.js](https://nodejs.org/) 22.13 or newer and pnpm 11.13.1.

```bash
corepack enable
git clone https://github.com/pledgeandgrow/pledgejs.git
cd pledgejs
pnpm install
pnpm build:packages
```

## Check your change

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Checks the types of every package. Run `pnpm build:packages` first. |
| `pnpm lint` | Runs the linter. Warnings count as errors. |
| `pnpm test` | Runs the tests, except the slow ones. |
| `pnpm test:slow` | Runs the slow tests. |
| `node scripts/new-app-check.mjs` | Makes a new app and checks what visitors get from it. |

To run one test file: `pnpm vitest run packages/server/src/image-transform.test.ts`.

After changing a public function or type, run `node scripts/api-report.mjs --update` and commit the result.

## Try it in an app

```bash
pnpm --filter pledgestack run build
node packages/create-pledge-app/bin/create-pledge-app.js my-app
```

Then run `node <this folder>/packages/cli/dist/bin.js dev` in `my-app`.

## Send a pull request

1. Work in your own fork and open the pull request against `main`.
2. Add a test that fails without your change.
3. Run `pnpm changeset` when users will notice the change, and describe it in their words. Start with `**Breaking:**` when it can break an app, and say what to do: the [release notes](docs/changelog.md) are made from these files.
4. Fill in the pull request form.

A few things we do not take, so nobody works for nothing: other UI libraries than React as the page renderer, native code inside the Node.js process, and a second production bundler. [VISION.md](VISION.md) says why.

## Where things are

| Folder | What is in it |
| --- | --- |
| `packages/cli` | The published `pledgestack` package and the `pledge` command |
| `packages/server`, `packages/core` | The server, routing and rendering |
| `packages/kit`, `packages/ui`, `packages/auth` … | Add-ons, published inside `pledgestack` |
| `packages/create-pledge-app` | The starter templates |
| `examples/ops-console` | A complete example app |
| `docs`, `site` | The documentation, and the site built from it |

The bundler is a separate project: [pledgepack](https://github.com/pledgeandgrow/pledgepack). Coding tools and agents should also read [AGENTS.md](AGENTS.md).

## License

Your contribution is published under the [MIT license](LICENSE), like the rest of the project.
