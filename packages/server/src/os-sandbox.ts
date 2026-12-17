/**
 * ROADMAP goal 48: Linux sandbox profile for `pledge start` (Fid's
 * `os_sandbox` model).
 *
 * Node cannot call landlock(2)/seccomp(2) itself, so the profile is
 * generated as data from the app's declared capabilities and handed to an
 * external launcher that is present on the host:
 *
 * - `landrun` — Landlock filesystem rules (`--ro/--rox/--rw`) plus Landlock
 *   ABI v4 TCP rules (`--bind-tcp`, `--connect-tcp`);
 * - `bwrap` (bubblewrap) — a mount namespace that exposes only the profile's
 *   paths (read-only or read-write), fresh /proc and /dev, no other
 *   namespaces shared except the network (the server must accept
 *   connections; outbound hosts stay limited by the egress allowlist).
 *
 * The seccomp part (`syscalls.deny`) is compiled to BPF by ./seccomp.ts and
 * loaded by bubblewrap (`--seccomp <fd>`). landrun has no seccomp option, so
 * under landrun the list is not enforced: `pledge start` says so at startup
 * (see `detectOsSandboxLauncher`), and a systemd unit can apply the
 * same list (`SystemCallFilter=~…`, see `systemdProperties`).
 *
 * Elsewhere (macOS, Windows, Linux without a launcher) `pledge start
 * --sandbox` refuses with a clear message instead of running unsandboxed.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';

// The profile describes a Linux filesystem: POSIX path semantics everywhere,
// whatever OS generates it (tests, `pledge doctor` on a dev machine).
const { dirname, isAbsolute, resolve, sep, join } = posix;

export interface OsSandboxProfile {
  version: 1;
  /** Landlock filesystem rules (absolute paths). */
  fs: {
    /** Read-only. */
    read: string[];
    /** Read + execute (the Node binary and shared libraries). */
    exec: string[];
    /** Read-write. */
    write: string[];
  };
  /** Landlock ABI v4 network rules. */
  net: {
    /** TCP ports the server may bind (its listen port). */
    bindTcp: number[];
    /** TCP ports server code may connect to; ignored when `unrestricted`. */
    connectTcp: number[];
    /** A bare `net` grant: no port restriction on outbound connections. */
    unrestricted: boolean;
  };
  /** Whether child processes may be spawned (`process` grant). */
  process: boolean;
  /** seccomp: syscall groups denied to the server process. */
  syscalls: { deny: string[] };
}

export interface OsSandboxInput {
  rootDir: string;
  /** Capability strings from the manifest (`fs:read:<p>`, `fs:write:<p>`, `net`, `net:<host>`, `db`, `process`, …). */
  capabilities: readonly string[];
  /** The port `pledge start` listens on. */
  port: number;
  /** Extra read-only paths (e.g. the framework install outside the app). */
  extraRead?: string[];
  /** Directory of the Node binary (default: dirname(process.execPath)). */
  nodeDir?: string;
  /** Temp dir writable by the server (default: os tmpdir, passed in by the caller). */
  tmpDir?: string;
  /** Hosts from `egress.allow` (`host` or `host:port`). */
  egressAllow?: readonly string[];
}

/** Read-only system paths Node needs on Linux (TLS roots, DNS, shared libs). */
export const LINUX_SYSTEM_READ = ['/etc/ssl', '/etc/ca-certificates', '/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', '/etc/localtime', '/usr/share/zoneinfo'];
/** Shared-library directories (read + execute). */
export const LINUX_SYSTEM_EXEC = ['/lib', '/lib64', '/usr/lib', '/usr/lib64'];
/** Device nodes Node opens. */
export const LINUX_DEVICES = ['/dev/null', '/dev/urandom', '/dev/random'];

/** Syscall groups a web server never needs (systemd `SystemCallFilter` group names). */
export const DEFAULT_DENIED_SYSCALLS = [
  '@clock', '@cpu-emulation', '@debug', '@module', '@mount', '@obsolete', '@raw-io', '@reboot', '@swap',
  'bpf', 'kexec_load', 'kexec_file_load', 'perf_event_open', 'ptrace', 'process_vm_readv', 'process_vm_writev',
  'userfaultfd', 'keyctl', 'add_key', 'request_key',
];

/** Default ports for the `db` capability (Postgres, MySQL, Redis, MongoDB). */
export const DB_PORTS = [5432, 3306, 6379, 27017];

/** Builds the sandbox profile from declared capabilities. Pure. */
export function osSandboxProfile(input: OsSandboxInput): OsSandboxProfile {
  const root = resolve(input.rootDir);
  const abs = (p: string) => (isAbsolute(p) ? resolve(p) : resolve(root, p));
  const read = new Set<string>([root, ...LINUX_SYSTEM_READ, ...LINUX_DEVICES, ...(input.extraRead ?? []).map(abs)]);
  const exec = new Set<string>([...LINUX_SYSTEM_EXEC, input.nodeDir ?? dirname(process.execPath)]);
  const write = new Set<string>();
  if (input.tmpDir) write.add(resolve(input.tmpDir));
  const connect = new Set<number>();
  let unrestricted = false;
  let processGrant = false;
  for (const c of input.capabilities) {
    if (c === 'fs' || c === 'fs:write') write.add(root);
    else if (c.startsWith('fs:write:')) write.add(abs(c.slice('fs:write:'.length)));
    else if (c.startsWith('fs:read:')) read.add(abs(c.slice('fs:read:'.length)));
    else if (c === 'net') unrestricted = true;
    else if (c.startsWith('net:')) {
      const port = /:(\d{1,5})$/.exec(c.slice(4))?.[1];
      if (port) connect.add(Number(port));
      else {
        connect.add(443);
        connect.add(80);
      }
    } else if (c === 'db') for (const p of DB_PORTS) connect.add(p);
    else if (c === 'process') processGrant = true;
  }
  for (const h of input.egressAllow ?? []) {
    const port = /:(\d{1,5})$/.exec(h)?.[1];
    if (port) connect.add(Number(port));
    else {
      connect.add(443);
      connect.add(80);
    }
  }
  // A writable path is also readable; drop read entries covered by a write entry.
  const sorted = (s: Set<string>) => [...s].sort();
  const writeList = sorted(write);
  const covered = (p: string) => writeList.some((w) => p === w || p.startsWith(w.endsWith(sep) ? w : w + sep));
  return {
    version: 1,
    fs: { read: sorted(read).filter((p) => !covered(p)), exec: sorted(exec), write: writeList },
    net: { bindTcp: [input.port], connectTcp: unrestricted ? [] : [...connect].sort((a, b) => a - b), unrestricted },
    process: processGrant,
    syscalls: { deny: processGrant ? DEFAULT_DENIED_SYSCALLS : [...DEFAULT_DENIED_SYSCALLS, 'execveat'] },
  };
}

export type OsSandboxLauncher = 'landrun' | 'bwrap';

/** Thrown when `--sandbox` was requested but cannot be enforced here. */
export class OsSandboxUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OsSandboxUnavailableError';
  }
}

/** Finds an executable on PATH (Linux semantics). Returns its absolute path or null. */
export function findOnPath(bin: string, envPath = process.env.PATH ?? '', exists: (p: string) => boolean = existsSync): string | null {
  for (const dir of envPath.split(':')) {
    if (!dir) continue;
    const candidate = join(dir, bin);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Picks the launcher, or throws `OsSandboxUnavailableError` with a clear
 * reason. landrun is preferred (it enforces the network rules too).
 */
export function detectOsSandboxLauncher(env: {
  platform: NodeJS.Platform | string;
  which: (bin: string) => string | null;
}): { launcher: OsSandboxLauncher; path: string } {
  if (env.platform !== 'linux') {
    throw new OsSandboxUnavailableError(
      `sandbox: 'landlock' needs Linux (Landlock LSM via landrun or bubblewrap); this host is ${env.platform}. ` +
        'Run without --sandbox (the Node permission model still applies) or deploy on Linux.',
    );
  }
  const landrun = env.which('landrun');
  if (landrun) return { launcher: 'landrun', path: landrun };
  const bwrap = env.which('bwrap');
  if (bwrap) return { launcher: 'bwrap', path: bwrap };
  throw new OsSandboxUnavailableError(
    "sandbox: 'landlock' needs a launcher: install landrun (https://github.com/Zouuup/landrun, kernel ≥ 5.13; ≥ 6.7 for network rules) " +
      'or bubblewrap (`apt install bubblewrap`). Refusing to start unsandboxed.',
  );
}

/** The command line that runs `program args…` inside the profile. Pure. */
export function osSandboxCommand(
  profile: OsSandboxProfile,
  launcher: { launcher: OsSandboxLauncher; path: string },
  program: string,
  args: readonly string[],
  options: { /** File descriptor holding the compiled seccomp program (bubblewrap only). */ seccompFd?: number } = {},
): { command: string; args: string[] } {
  const out: string[] = [];
  if (launcher.launcher === 'landrun') {
    if (options.seccompFd !== undefined) throw new Error('landrun cannot load a seccomp filter: use bubblewrap for seccomp');
    for (const p of profile.fs.read) out.push('--ro', p);
    for (const p of profile.fs.exec) out.push('--rox', p);
    for (const p of profile.fs.write) out.push('--rw', p);
    for (const port of profile.net.bindTcp) out.push('--bind-tcp', String(port));
    if (profile.net.unrestricted) out.push('--unrestricted-network');
    else for (const port of profile.net.connectTcp) out.push('--connect-tcp', String(port));
    out.push('--', program, ...args);
    return { command: launcher.path, args: out };
  }
  // bubblewrap: only the profile's paths exist inside the namespace.
  if (options.seccompFd !== undefined) out.push('--seccomp', String(options.seccompFd));
  out.push('--die-with-parent', '--new-session', '--unshare-all', '--share-net', '--proc', '/proc', '--dev', '/dev');
  for (const p of profile.fs.exec) out.push('--ro-bind-try', p, p);
  for (const p of profile.fs.read) {
    if (p.startsWith('/dev/')) continue; // provided by --dev
    out.push('--ro-bind-try', p, p);
  }
  for (const p of profile.fs.write) out.push('--bind', p, p);
  out.push('--', program, ...args);
  return { command: launcher.path, args: out };
}

/**
 * systemd unit properties equivalent to the profile (for operators who run
 * `pledge start` under systemd: `systemd-run -p … pledge start`).
 */
export function systemdProperties(profile: OsSandboxProfile): string[] {
  const props = [
    'ProtectSystem=strict',
    'ProtectHome=read-only',
    'PrivateDevices=yes',
    'NoNewPrivileges=yes',
    'RestrictNamespaces=yes',
    'LockPersonality=yes',
    `SystemCallFilter=~${profile.syscalls.deny.join(' ')}`,
  ];
  if (profile.fs.write.length) props.push(`ReadWritePaths=${profile.fs.write.join(' ')}`);
  if (!profile.net.unrestricted) {
    props.push(`SocketBindAllow=tcp:${profile.net.bindTcp.join(',')}`, 'SocketBindDeny=any');
  }
  return props;
}
