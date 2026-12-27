/**
 * `pledge --help` text and the list of supported commands.
 *
 * Kept out of bin.ts (which runs on import) so help.test.ts can assert that
 * the help lists exactly the commands bin.ts dispatches (ROADMAP goal 30).
 */

import { COMMAND_OPTIONS, OPTIONS, type CliOption } from './options';

/** Supported CLI commands, in help order: [name, one-line description]. */
export const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['init', 'Add PledgeJS to an existing project (detects Next.js, Vite, CRA)'],
  ['dev', 'Start the development server'],
  ['build', 'Build for production'],
  ['start', 'Start the production server'],
  ['release', 'Show, roll back or prune releases made with build --release'],
  ['egress', 'Outbound hosts the app reached that the config does not allow'],
  ['add', 'Add a resource, sign-in or payments; `add list` shows every add-on'],
  ['verify', 'Rebuild and compare byte for byte with the build output'],
  ['routes', 'List every page, API route and layout of the app'],
  ['seo', 'Check a running copy of the site as a search engine would'],
  ['doctor', 'Find common problems (--production, --fix, --json)'],
  ['support', 'Write a file about this project to attach to a bug report'],
  ['upgrade', 'Update PledgeJS; --security installs fixes for known advisories'],
  ['deploy', 'Deploy to an optional managed platform; `deploy init` writes self-hosting files'],
  ['docker', 'Write a Dockerfile, .dockerignore or docker-compose.yml'],
  ['auth', 'Rotate the session secret'],
  ['sessions', 'Incident: sign people out'],
  ['maintenance', 'Incident: show a maintenance page on every instance'],
  ['codemod', 'Run a code transformation'],
  ['clean', 'Remove generated files and caches'],
  ['typecheck', 'Run the TypeScript checker'],
  ['typegen', 'Write the types of routes, params and search params'],
  ['audit', 'List security escape hatches, and what dependencies can do'],
  ['qualify', 'Evidence that each security rule holds'],
  ['probe', 'Attack a running copy of your app and report what gives way'],
  ['onion', 'Set up and check a Tor onion service'],
  ['privacy', 'Write the privacy manifest: personal fields and contacted hosts'],
  ['report', 'Compliance report: access, data, network, dependencies, build'],
];

/** What `pledge <command> --help` says beyond the options. */
const COMMAND_HELP: Record<string, { args?: string; about: string; examples?: readonly string[] }> = {
  init: {
    about: 'Add PledgeJS to an existing project (detects Next.js, Vite, CRA)',
  },
  dev: {
    about: 'Start the development server',
    examples: ['pledge dev --port 8080'],
  },
  build: {
    about: 'Build for production. build --release: into a fresh .pledge-releases/ folder, switched to atomically once the build succeeds',
    examples: ['pledge build', 'pledge build --release'],
  },
  start: {
    about: 'Start the production server (Node — first-class self-hosting target). start --reload [--workers <n>]: switch to each new verified release (pledge build --release) without dropping a request. start --profile [--seconds <n>]: record where the time goes and write a flame graph to .pledge-profile/',
    examples: ['pledge start', 'pledge start --reload --workers 4'],
  },
  release: { args: 'status | rollback | prune',
    about: 'Releases from pledge build --release: release status, release rollback (the previous release, picked up by start --reload), release prune',
  },
  egress: {
    about: 'Outbound hosts pledge dev saw the app reach that egress.allow does not cover, with the routes that reached them (--json). egress --write: approve them in pledge.egress.json, a one-file diff to review',
  },
  add: { args: '<list | resource | auth | payments> [name] [field:type…]',
    about: 'pledge add list: every add-on (pledgestack/<subpath>) and generator. Generators: pledge add resource <name> [field:type…] | auth | payments',
    examples: ['pledge add list', 'pledge add resource invoice number:string total:number'],
  },
  verify: {
    about: 'Rebuild into a sibling dir and compare byte for byte with the build output',
  },
  routes: {
    about: 'Every address the app answers, with the file behind it and the params it takes. --json for scripts.',
    examples: ['pledge routes'],
  },
  seo: {
    about: 'Reads every page it can reach from the home page and the sitemap, without signing in. Reports broken links, missing or repeated titles and descriptions, pages without one h1, images without alt text, links that redirect, pages nothing links to, canonical addresses that lead elsewhere and structured data with missing fields. Exits 1 on errors, with --strict also on warnings.',
    examples: ['pledge build && pledge start &', 'pledge seo --json > seo.json'],
  },
  doctor: {
    about: 'Diagnose common issues (--production for prod checks, --fix to apply safe fixes)',
    examples: ['pledge doctor --production'],
  },
  support: {
    about: 'Versions, system, settings by name, routes and what doctor finds, in pledge-support.json. Never values of settings, environment variables, source code or your user name. Read it before you send it.',
  },
  upgrade: {
    about: 'Check for a newer version, update package.json and install. upgrade --security: install the fixes for advisories (OSV) on installed packages; a fix still inside the one-day release wait gets a dated exception that lapses on its own (--check: report only)',
  },
  deploy: { args: '[init]',
    about: 'Publish on an optional managed platform. vercel: the whole app, its server as a Vercel Function (a Git push deploys it too). cloudflare, netlify: the static site (.pledge/static) only, so it stops when a page, API route or middleware needs the server. --force publishes the static pages alone. deploy init --target node|docker|procfile|render|fly|helm writes self-hosting templates',
    examples: ['pledge deploy init --target docker', 'pledge deploy --target vercel --dry-run'],
  },
  docker: { args: '[compose | ignore | check]',
    about: 'Write a Dockerfile (for a pnpm project), .dockerignore or docker-compose.yml, or check the ones you have',
    examples: ['pledge docker', 'pledge docker compose'],
  },
  auth: { args: 'rotate-secret',
    about: 'Auth/session maintenance (pledge auth rotate-secret [--revoke-all])',
    examples: ['pledge auth rotate-secret'],
  },
  sessions: { args: 'revoke',
    about: 'Incident: revoke sessions in the shared store (pledge sessions revoke --all | --user <id>)',
    examples: ['pledge sessions revoke --all', 'pledge sessions revoke --user 42'],
  },
  maintenance: { args: '<on | off | status>',
    about: 'Incident: 503 maintenance page on every instance (pledge maintenance on [--message <text>] | off | status)',
    examples: ['pledge maintenance on --message "Back at 14:00 UTC"'],
  },
  codemod: { args: '<name> [path]',
    about: 'Run code transformations (pledge codemod <name> <path>)',
    examples: ['pledge codemod next-to-pledge src/ --dry-run'],
  },
  clean: {
    about: 'Remove the output folder, .pledge-cache, TypeScript, ESLint and Vite caches, and the PledgePack cache of this user, which all projects share',
  },
  typecheck: { args: '[folder]',
    about: 'Run TypeScript type checking (tsc --noEmit)',
  },
  typegen: {
    about: 'Write the typed-routes declaration (.pledge/__pledge_route_types.d.ts): routes, params and page search params',
  },
  audit: { args: '[folder | capabilities | verify-log <file>]',
    about: 'List security escape hatches; fails on any without a // SAFETY: comment (--json). audit --diff <ref> [--markdown] shows only what changed since a git ref (PR comment); audit verify-log <file> checks an audit log hash chain; audit capabilities [--check | --diff <ref>] records what each dependency can do (fs, net, env…) and reports a dependency that gained a capability',
    examples: ['pledge audit --diff origin/main --markdown', 'pledge audit capabilities --check'],
  },
  qualify: {
    about: 'Emit JSON evidence that each security rule holds (--run executes the tests). qualify --no-js [--url]: every page of a running copy works with JavaScript off (Tor Browser "Safest"): no blank pages, forms that post without JS, no links or buttons that need it, sprouts that render on the server; exits 1 otherwise.',
  },
  probe: {
    about: 'Dynamic checks against a running copy of the app, aimed at every route and page from the access inventory: sign-in, CSRF, open redirects, path traversal and exposed files, header injection, reflected markup, SSRF (canary on this machine), error details, headers and cookie flags. --url (default http://127.0.0.1:3000; another host needs --remote), --only <checks>, --json, --sarif <file>. Exits 1 on errors. Probe only deployments you own.',
  },
  onion: { args: '<torrc | check>',
    about: 'Onion service (docs/onion.md). onion torrc: the torrc block (forwarding to the onion listener, circuit IDs for per-circuit rate limits, Tor DoS and proof-of-work defenses). onion check: fails when a page loads anything from a clearnet host; pledge build runs it when onion is configured.',
  },
  privacy: {
    about: 'Write the privacy manifest: every personal field (retention, purposes, encryption) and every host the app may contact (--json, --markdown, --check)',
  },
  report: { args: '[access | build | attest | verify]',
    about: 'Compliance report: access control, personal data, data flows, network, dependencies, security rules, exceptions, runtime and build in one pledge-report/v1 JSON (.pledge/report/report.json); exits 1 on errors, --strict also on warnings (--json, --markdown, --output, --sarif <file> for code scanning). report --diff <ref>: only the security-relevant changes since a git ref, as a pull-request comment; exits 1 on new errors. report --against <report.json>: what changed since a signed report. report attest: after pledge build, binds report.json to the build (__pledge__/attestation.json, signed with PLEDGE_BUILD_SIGN_KEY). report verify [dir]: checks a deployed build against its attestation (--digest: the signed digest). report verify --url <site> [--key <hex>]: checks a live site from outside against its published attestation (publishAttestation: true): signature, signer, and every file browsers download. report access --openapi <file>: the attack surface as OpenAPI 3.1 for Burp, ZAP or Postman. report access: who can do what (--markdown). report build: client JS per route, the files each route loads and the size history across builds (.pledge/report/build.html)',
    examples: ['pledge report', 'pledge report access --markdown'],
  },
};

export const COMMAND_NAMES: readonly string[] = COMMANDS.map(([name]) => name);

export function helpText(): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length)) + 2;
  const commands = COMMANDS.map(([name, desc]) => `    ${name.padEnd(width)}${desc}`).join('\n');
  return `
  PledgeJS — the hardened full-stack framework for dashboards, portals and shops

  Usage:
    pledge <command> [options]

  Commands:
${commands}

  Options:
    -h, --help               Show the help; pledge <command> --help lists the options of one command
    -v, --verbose            Say more
    --version                Print the version

  Self-hosting (first-class):
    pledge build && pledge start          Node server
    pledge docker                         Dockerfile for the Node server

  Examples:
    pledge dev --port 8080
    pledge build
    pledge doctor --production
    pledge seo
    pledge deploy --target vercel --dry-run   (optional managed platform)

  New project: npm create pledge-app@latest
`;
}

/** The help of one command, or null when there is no such command. */
export function commandHelpText(name: string): string | null {
  const help = COMMAND_HELP[name];
  if (!help) return null;
  const options = COMMAND_OPTIONS[name].map((option) => {
    const { type, about, ...rest } = OPTIONS[option] as CliOption;
    return [`${rest.short ? `-${rest.short}, ` : ''}--${option}${type === 'string' ? ' <value>' : ''}`, about];
  });
  const width = Math.max(0, ...options.map(([flag]) => flag.length)) + 2;
  return [
    '',
    `  Usage: pledge ${name}${help.args ? ` ${help.args}` : ''}${options.length ? ' [options]' : ''}`,
    '',
    ...wrap(help.about.charAt(0).toUpperCase() + help.about.slice(1), 78).map((line) => `  ${line}`),
    ...(options.length ? ['', '  Options:', ...options.map(([flag, about]) => `    ${flag.padEnd(width)}${about}`)] : []),
    ...(help.examples ? ['', '  Examples:', ...help.examples.map((e) => `    ${e}`)] : []),
    '',
  ].join('\n');
}

function wrap(text: string, width: number): string[] {
  const lines = [''];
  for (const word of text.split(' ')) {
    if (lines[lines.length - 1] && lines[lines.length - 1].length + word.length >= width) lines.push('');
    lines[lines.length - 1] += (lines[lines.length - 1] ? ' ' : '') + word;
  }
  return lines;
}

/**
 * ROADMAP goal 31: Node (`pledge start`) and Docker (`pledge docker`) are the
 * first-class targets; the managed platforms behind `pledge deploy` are
 * optional. Printed at the top of every `pledge deploy` run.
 */
export function deployOptionalNotice(): string {
  return (
    '\n  ℹ Cloudflare, Vercel and Netlify are optional deploy targets.\n' +
    '    First-class self-hosting: `pledge build && pledge start` (Node) or `pledge docker` (Docker).\n'
  );
}
