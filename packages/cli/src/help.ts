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
  ['build', 'Build for production'],
  ['start', 'Start the production server (Node — first-class self-hosting target)'],
  ['add', 'Generators: pledge add resource <name> [field:type…] | auth | payments'],
  ['verify', 'Rebuild into a sibling dir and compare byte for byte with the build output'],
  ['doctor', 'Diagnose common issues (--production for prod checks, --fix to apply safe fixes)'],
  ['upgrade', 'Check for a newer version, update package.json and install'],
  ['deploy', 'Deploy to an optional managed platform (cloudflare, vercel, netlify); deploy init --target node|docker|procfile|render|fly|helm writes self-hosting templates'],
  ['docker', 'Generate Dockerfile, .dockerignore, docker-compose.yml (first-class self-hosting)'],
  ['auth', 'Auth/session maintenance (pledge auth rotate-secret [--revoke-all])'],
  ['sessions', 'Incident: revoke sessions in the shared store (pledge sessions revoke --all | --user <id>)'],
  ['maintenance', 'Incident: 503 maintenance page on every instance (pledge maintenance on [--message <text>] | off | status)'],
  ['codemod', 'Run code transformations (pledge codemod <name> <path>)'],
  ['clean', 'Remove generated artifacts (.pledge, .pledge-cache)'],
  ['typecheck', 'Run TypeScript type checking (tsc --noEmit)'],
  ['typegen', 'Write the typed-routes declaration (.pledge/__pledge_route_types.d.ts): routes, params and page search params'],
  ['audit', 'List security escape hatches; fails on any without a // SAFETY: comment (--json). audit --diff <ref> [--markdown] shows only what changed since a git ref (PR comment); audit verify-log <file> checks an audit log hash chain'],
  ['qualify', 'Emit JSON evidence that each security rule holds (--run executes the tests)'],
];

export const COMMAND_NAMES: readonly string[] = COMMANDS.map(([name]) => name);

export function helpText(): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length)) + 2;
  const commands = COMMANDS.map(([name, desc]) => `    ${name.padEnd(width)}${desc}`).join('\n');
  return `
  PledgeStack — the secure React framework for dashboards, portals and shops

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
    pledge qualify > security-evidence.json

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
