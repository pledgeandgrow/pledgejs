---
"create-pledge-app": minor
---

Scaffolding fixes and create-next-app parity:

- Fix: installing dependencies failed on Windows with Node 20.12+ (spawning `pnpm.cmd`/`npm.cmd` directly is refused since CVE-2024-27980), and pnpm was never detected there; package managers now run through `cmd.exe`.
- Fix: the saas, ecommerce and portal starters needed a secret before their first `pledge dev`; a git-ignored `.env.development.local` with random development secrets is now generated, plus a documented `.env.example` for every starter that reads environment variables.
- Fix: `pledgepack` now uses the range the resolved `pledgestack` release declares, instead of the newest pledgepack, so both use one binary.
- Fix: unknown options and template names are refused with the valid list (a typo such as `--tempalte blog` used to make "blog" the project name); errors print one line instead of a stack trace.
- New: `--help`, `--version`, `--yes`, `--use-pnpm|npm|yarn|bun`, `--no-git`; `.` scaffolds into the current empty directory; without a terminal (CI) the defaults are used instead of waiting on a prompt.
- New: `git init` with a first commit, a generated `README.md`, next steps printed for the chosen package manager, `security.txt` `Expires` set one year out, and `engines.node >=22.13.0` for the `node:sqlite` starters (with a warning on older Node).
- The registry lookup honours `npm_config_registry` and times out after 8 s; the `bin` prints a clear message on Node < 20.
