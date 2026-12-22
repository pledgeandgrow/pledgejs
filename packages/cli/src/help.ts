/**
 * `pledge --help` text and the list of supported commands.
 *
 * Kept out of bin.ts (which runs on import) so help.test.ts can assert that
 * the help lists exactly the commands bin.ts dispatches (ROADMAP goal 30).
 */

/** Supported CLI commands, in help order: [name, one-line description]. */
export const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['init', 'Add PledgeStack to an existing project (detects Next.js, Vite, CRA)'],
  ['dev', 'Start the development server'],
  ['build', 'Build for production. build --release: into a fresh .pledge-releases/ folder, switched to atomically once the build succeeds'],
  ['start', 'Start the production server (Node — first-class self-hosting target). start --reload [--workers <n>]: switch to each new verified release (pledge build --release) without dropping a request. start --profile [--seconds <n>]: record where the time goes and write a flame graph to .pledge-profile/'],
  ['release', 'Releases from pledge build --release: release status, release rollback (the previous release, picked up by start --reload), release prune'],
  ['egress', 'Outbound hosts pledge dev saw the app reach that egress.allow does not cover, with the routes that reached them (--json). egress --write: approve them in pledge.egress.json, a one-file diff to review'],
  ['add', 'pledge add list: every add-on (pledgestack/<subpath>) and generator. Generators: pledge add resource <name> [field:type…] | auth | payments'],
  ['verify', 'Rebuild into a sibling dir and compare byte for byte with the build output'],
  ['doctor', 'Diagnose common issues (--production for prod checks, --fix to apply safe fixes)'],
  ['upgrade', 'Check for a newer version, update package.json and install. upgrade --security: install the fixes for advisories (OSV) on installed packages; a fix still inside the one-day release wait gets a dated exception that lapses on its own (--check: report only)'],
  ['deploy', 'Deploy to an optional managed platform (cloudflare, vercel, netlify); deploy init --target node|docker|procfile|render|fly|helm writes self-hosting templates'],
  ['docker', 'Generate Dockerfile, .dockerignore, docker-compose.yml (first-class self-hosting)'],
  ['auth', 'Auth/session maintenance (pledge auth rotate-secret [--revoke-all])'],
  ['sessions', 'Incident: revoke sessions in the shared store (pledge sessions revoke --all | --user <id>)'],
  ['maintenance', 'Incident: 503 maintenance page on every instance (pledge maintenance on [--message <text>] | off | status)'],
  ['codemod', 'Run code transformations (pledge codemod <name> <path>)'],
  ['clean', 'Remove generated artifacts (.pledge, .pledge-cache)'],
  ['typecheck', 'Run TypeScript type checking (tsc --noEmit)'],
  ['typegen', 'Write the typed-routes declaration (.pledge/__pledge_route_types.d.ts): routes, params and page search params'],
  ['audit', 'List security escape hatches; fails on any without a // SAFETY: comment (--json). audit --diff <ref> [--markdown] shows only what changed since a git ref (PR comment); audit verify-log <file> checks an audit log hash chain; audit capabilities [--check | --diff <ref>] records what each dependency can do (fs, net, env…) and reports a dependency that gained a capability'],
  ['qualify', 'Emit JSON evidence that each security rule holds (--run executes the tests). qualify --no-js [--url]: every page of a running copy works with JavaScript off (Tor Browser "Safest"): no blank pages, forms that post without JS, no links or buttons that need it, sprouts that render on the server; exits 1 otherwise.'],
  ['probe', 'Dynamic checks against a running copy of the app, aimed at every route and page from the access inventory: sign-in, CSRF, open redirects, path traversal and exposed files, header injection, reflected markup, SSRF (canary on this machine), error details, headers and cookie flags. --url (default http://127.0.0.1:3000; another host needs --remote), --only <checks>, --json, --sarif <file>. Exits 1 on errors. Probe only deployments you own.'],
  ['onion', 'Onion service (docs/onion.md). onion torrc: the torrc block (forwarding to the onion listener, circuit IDs for per-circuit rate limits, Tor DoS and proof-of-work defenses). onion check: fails when a page loads anything from a clearnet host; pledge build runs it when onion is configured.'],
  ['privacy', 'Write the privacy manifest: every personal field (retention, purposes, encryption) and every host the app may contact (--json, --markdown, --check)'],
  ['report', 'Compliance report: access control, personal data, data flows, network, dependencies, security rules, exceptions, runtime and build in one pledge-report/v1 JSON (.pledge/report/report.json); exits 1 on errors, --strict also on warnings (--json, --markdown, --output, --sarif <file> for code scanning). report --diff <ref>: only the security-relevant changes since a git ref, as a pull-request comment; exits 1 on new errors. report --against <report.json>: what changed since a signed report. report attest: after pledge build, binds report.json to the build (__pledge__/attestation.json, signed with PLEDGE_BUILD_SIGN_KEY). report verify [dir]: checks a deployed build against its attestation (--digest: the signed digest). report verify --url <site> [--key <hex>]: checks a live site from outside against its published attestation (publishAttestation: true): signature, signer, and every file browsers download. report access --openapi <file>: the attack surface as OpenAPI 3.1 for Burp, ZAP or Postman. report access: who can do what (--markdown). report build: client JS per route, the files each route loads and the size history across builds (.pledge/report/build.html)'],
];

export const COMMAND_NAMES: readonly string[] = COMMANDS.map(([name]) => name);

export function helpText(): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length)) + 2;
  const commands = COMMANDS.map(([name, desc]) => `    ${name.padEnd(width)}${desc}`).join('\n');
  return `
  PledgeStack — the hardened full-stack framework for dashboards, portals and shops

  Usage:
    pledge <command> [options]

  Commands:
${commands}

  Options:
    -p, --port <number>      Server port (default: 3000)
    -H, --hostname <string>  Server hostname (default: localhost)
    -v, --verbose            Show detailed output
    -c, --check              Report only, write nothing (upgrade, codemod)
    --https                  \`pledge dev\` over https with a self-signed certificate made at startup (Secure cookies as in production)
    --json                   Machine-readable output (audit)
    --run                    Run the security tests, not just check they exist (qualify)
    --sandbox                Run \`pledge start\` in a Linux Landlock sandbox (landrun/bubblewrap)
    --verify                 \`pledge start\`: refuse to serve if the build output differs from its integrity record
    --version                Print the pledge CLI version
    -h, --help               Show this help message

  Self-hosting (first-class):
    pledge build && pledge start          Node server
    pledge docker                         Dockerfile for the Node server

  Examples:
    pledge dev --port 8080
    pledge dev --https
    pledge build
    pledge start
    pledge doctor --production
    pledge verify
    pledge upgrade --check
    pledge codemod next-to-pledge src/ --dry-run
    pledge docker compose
    pledge deploy --target vercel --dry-run   (optional managed platform)
    pledge auth rotate-secret
    pledge sessions revoke --all
    pledge maintenance on --message "Back at 14:00 UTC"
    pledge audit --json
    pledge audit --diff origin/main --markdown
    pledge audit capabilities --check
    pledge qualify > security-evidence.json
    pledge privacy --markdown > PRIVACY-MANIFEST.md

  New project: npm create pledge-app@latest
`;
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
