/**
 * Every option of the `pledge` command, and which command reads which.
 * bin.ts parses with it, and `pledge <command> --help` prints it.
 */
export interface CliOption {
  type: 'string' | 'boolean';
  short?: string;
  /** One line for the help. */
  about: string;
}

export const OPTIONS = {
  port: { type: 'string', short: 'p', about: 'Port to use (default 3000)' },
  hostname: { type: 'string', short: 'H', about: 'Address to listen on (default localhost)' },
  verbose: { type: 'boolean', short: 'v', about: 'Say more' },
  check: { type: 'boolean', short: 'c', about: 'Report only, change nothing' },
  production: { type: 'boolean', about: 'Also check what a production server needs' },
  force: { type: 'boolean', about: 'Replace files that exist' },
  'skip-install': { type: 'boolean', about: 'Leave installing to you' },
  'skip-codemods': { type: 'boolean', about: 'Do not change your code' },
  'dry-run': { type: 'boolean', about: 'Show what would happen' },
  target: { type: 'string', about: 'Where to deploy' },
  branch: { type: 'string', about: 'Branch name for the platform' },
  project: { type: 'string', about: 'Project name on the platform' },
  output: { type: 'string', short: 'o', about: 'File to write' },
  static: { type: 'boolean', about: 'Serve only files, with the native server' },
  dist: { type: 'string', about: 'Folder to compare with' },
  keep: { type: 'boolean', about: 'Keep the rebuilt folder' },
  json: { type: 'boolean', about: 'Machine-readable output' },
  run: { type: 'boolean', about: 'Run the tests, not just check that they exist' },
  sandbox: { type: 'boolean', about: 'Run in a Linux Landlock sandbox' },
  verify: { type: 'boolean', about: 'Refuse to serve a build that was changed' },
  fix: { type: 'boolean', about: 'Apply the safe fixes' },
  diff: { type: 'string', about: 'Only what changed since this git ref' },
  https: { type: 'boolean', about: 'Serve over https with a certificate made at startup' },
  markdown: { type: 'boolean', about: 'Markdown output' },
  strict: { type: 'boolean', about: 'Fail on warnings too' },
  against: { type: 'string', about: 'Compare with this signed report' },
  key: { type: 'string', about: 'Public key of the signer (hex)' },
  url: { type: 'string', about: 'Address of the running site (default http://127.0.0.1:3000)' },
  remote: { type: 'boolean', about: 'Allow an address that is not on this machine' },
  only: { type: 'string', about: 'Checks to run, separated by commas' },
  sarif: { type: 'string', about: 'Write findings for code scanning to this file' },
  openapi: { type: 'string', about: 'Write the attack surface as OpenAPI to this file' },
  'no-js': { type: 'boolean', about: 'Check that pages work without JavaScript' },
  digest: { type: 'string', about: 'The signed digest' },
  release: { type: 'boolean', about: 'Build into a fresh release folder and switch to it' },
  write: { type: 'boolean', about: 'Approve what was found' },
  security: { type: 'boolean', about: 'Install fixes for known advisories' },
  reload: { type: 'boolean', about: 'Switch to each new release without dropping a request' },
  workers: { type: 'string', about: 'Number of processes, 1 to 64' },
  profile: { type: 'boolean', about: 'Record where the time goes' },
  seconds: { type: 'string', about: 'How long to record, 1 to 3600' },
  all: { type: 'boolean', about: 'Everyone' },
  user: { type: 'string', about: 'One person, by id' },
  message: { type: 'string', about: 'Text on the page' },
  'revoke-all': { type: 'boolean', about: 'Also sign everyone out' },
  help: { type: 'boolean', short: 'h', about: 'Show the help, also of one command' },
  version: { type: 'boolean', about: 'Print the version' },
} as const satisfies Record<string, CliOption>;

export type OptionName = keyof typeof OPTIONS;

/** Read by every command. */
export const COMMON_OPTIONS: readonly OptionName[] = ['help', 'version', 'verbose'];

export const COMMAND_OPTIONS: Record<string, readonly OptionName[]> = {
  init: ['force', 'skip-install'],
  dev: ['port', 'hostname', 'https'],
  build: ['release'],
  start: ['port', 'hostname', 'static', 'sandbox', 'verify', 'reload', 'workers', 'profile', 'seconds'],
  release: [],
  egress: ['write', 'json'],
  add: ['force', 'dry-run'],
  verify: ['dist', 'keep'],
  routes: ['json'],
  seo: ['url', 'remote', 'json', 'strict'],
  doctor: ['production', 'fix', 'json'],
  support: ['output'],
  upgrade: ['check', 'security', 'force', 'skip-codemods', 'skip-install'],
  deploy: ['target', 'dry-run', 'branch', 'project', 'port', 'force'],
  docker: ['port', 'output'],
  auth: ['revoke-all'],
  sessions: ['all', 'user'],
  maintenance: ['message'],
  codemod: ['dry-run', 'check'],
  clean: [],
  typecheck: [],
  typegen: [],
  audit: ['json', 'diff', 'markdown', 'output', 'check'],
  qualify: ['run', 'no-js', 'url', 'remote', 'json', 'sarif'],
  probe: ['url', 'remote', 'only', 'json', 'sarif'],
  onion: ['json', 'output'],
  privacy: ['json', 'markdown', 'check', 'output'],
  report: ['json', 'markdown', 'check', 'strict', 'run', 'diff', 'against', 'digest', 'sarif', 'openapi', 'url', 'key', 'output'],
};

/** The entry of `list` a typo was probably meant to be. */
export function closest(word: string, list: readonly string[]): string | undefined {
  const distance = (a: string, b: string): number => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let k = 1; k <= b.length; k++) next[k] = Math.min(next[k - 1] + 1, row[k] + 1, row[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  };
  const limit = word.length <= 4 ? 1 : word.length <= 7 ? 2 : 3;
  const ranked = list.map((entry) => ({ entry, d: entry.startsWith(word) && word.length >= 3 ? 0 : distance(word.toLowerCase(), entry.toLowerCase()) })).sort((x, y) => x.d - y.d);
  return ranked[0] && ranked[0].d <= limit ? ranked[0].entry : undefined;
}
