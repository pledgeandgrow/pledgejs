/**
 * ROADMAP goal 48: Linux sandbox profile for `pledge start` — pure parts
 * (profile from capabilities, launcher command, platform refusal). Real
 * Landlock enforcement needs a Linux host with landrun/bubblewrap and is
 * not exercised here.
 */
import { describe, it, expect } from 'vitest';
import {
  osSandboxProfile, osSandboxCommand, detectOsSandboxLauncher, findOnPath, systemdProperties,
  OsSandboxUnavailableError, DEFAULT_DENIED_SYSCALLS, DB_PORTS,
} from './os-sandbox';

const base = { rootDir: '/srv/app', port: 3000, nodeDir: '/usr/local/bin', tmpDir: '/tmp' };

describe('goal 48: osSandboxProfile', () => {
  it('default (no grants): app + system paths read-only, only tmp writable, no outbound ports', () => {
    const p = osSandboxProfile({ ...base, capabilities: [] });
    expect(p.version).toBe(1);
    expect(p.fs.read).toContain('/srv/app');
    expect(p.fs.read).toContain('/etc/ssl');
    expect(p.fs.read).toContain('/dev/urandom');
    expect(p.fs.exec).toEqual(['/lib', '/lib64', '/usr/lib', '/usr/lib64', '/usr/local/bin']);
    expect(p.fs.write).toEqual(['/tmp']);
    expect(p.net).toEqual({ bindTcp: [3000], connectTcp: [], unrestricted: false });
    expect(p.process).toBe(false);
    expect(p.syscalls.deny).toEqual(expect.arrayContaining(['ptrace', '@mount', 'bpf', 'execveat']));
  });

  it('declared capabilities widen exactly what they name', () => {
    const p = osSandboxProfile({
      ...base,
      capabilities: ['fs:write:uploads', 'fs:read:/data/geo', 'net:api.stripe.com', 'net:smtp.example:587', 'db', 'process'],
      egressAllow: ['cache.internal:6380'],
    });
    expect(p.fs.write).toEqual(['/srv/app/uploads', '/tmp']);
    expect(p.fs.read).toContain('/data/geo');
    expect(p.net.connectTcp).toEqual([...new Set([80, 443, 587, 6380, ...DB_PORTS])].sort((a, b) => a - b));
    expect(p.process).toBe(true);
    expect(p.syscalls.deny).toEqual(DEFAULT_DENIED_SYSCALLS);
  });

  it('a bare net grant is unrestricted; fs/fs:write opens the app root (and drops it from read)', () => {
    const p = osSandboxProfile({ ...base, capabilities: ['net', 'fs:write'] });
    expect(p.net.unrestricted).toBe(true);
    expect(p.net.connectTcp).toEqual([]);
    expect(p.fs.write).toContain('/srv/app');
    expect(p.fs.read).not.toContain('/srv/app');
  });
});

describe('goal 48: launcher detection refuses clearly', () => {
  it('refuses on non-Linux hosts', () => {
    for (const platform of ['win32', 'darwin', 'freebsd']) {
      expect(() => detectOsSandboxLauncher({ platform, which: () => '/usr/bin/landrun' })).toThrow(OsSandboxUnavailableError);
      expect(() => detectOsSandboxLauncher({ platform, which: () => null })).toThrow(new RegExp(`needs Linux.*${platform}`));
    }
  });

  it('refuses on Linux without landrun or bubblewrap', () => {
    expect(() => detectOsSandboxLauncher({ platform: 'linux', which: () => null })).toThrow(/install landrun.*bubblewrap.*Refusing to start unsandboxed/);
  });

  it('prefers landrun, falls back to bwrap', () => {
    expect(detectOsSandboxLauncher({ platform: 'linux', which: (b) => `/usr/bin/${b}` })).toEqual({ launcher: 'landrun', path: '/usr/bin/landrun' });
    expect(detectOsSandboxLauncher({ platform: 'linux', which: (b) => (b === 'bwrap' ? '/usr/bin/bwrap' : null) })).toEqual({ launcher: 'bwrap', path: '/usr/bin/bwrap' });
  });

  it('findOnPath searches PATH entries', () => {
    expect(findOnPath('landrun', '/a:/b', (p) => p === '/b/landrun')).toBe('/b/landrun');
    expect(findOnPath('landrun', '/a', () => false)).toBeNull();
  });
});

describe('goal 48: launcher command construction', () => {
  const profile = osSandboxProfile({ ...base, capabilities: ['fs:write:uploads', 'net:api.example'] });

  it('landrun: --ro/--rox/--rw rules, bind + connect TCP ports, then the program', () => {
    const { command, args } = osSandboxCommand(profile, { launcher: 'landrun', path: '/usr/bin/landrun' }, '/usr/local/bin/node', ['/srv/app/node_modules/.bin/pledge', 'start']);
    expect(command).toBe('/usr/bin/landrun');
    const joined = args.join(' ');
    expect(joined).toContain('--ro /srv/app ');
    expect(joined).toContain('--rox /usr/local/bin');
    expect(joined).toContain('--rw /srv/app/uploads');
    expect(joined).toContain('--bind-tcp 3000');
    expect(joined).toContain('--connect-tcp 443');
    expect(joined).not.toContain('--unrestricted-network');
    expect(args.slice(args.indexOf('--'))).toEqual(['--', '/usr/local/bin/node', '/srv/app/node_modules/.bin/pledge', 'start']);
  });

  it('landrun with a bare net grant uses --unrestricted-network', () => {
    const p = osSandboxProfile({ ...base, capabilities: ['net'] });
    const { args } = osSandboxCommand(p, { launcher: 'landrun', path: 'landrun' }, 'node', []);
    expect(args).toContain('--unrestricted-network');
    expect(args).not.toContain('--connect-tcp');
  });

  it('bwrap: fresh namespaces, read-only binds, writable binds only for grants', () => {
    const { command, args } = osSandboxCommand(profile, { launcher: 'bwrap', path: '/usr/bin/bwrap' }, 'node', ['pledge', 'start']);
    expect(command).toBe('/usr/bin/bwrap');
    expect(args.slice(0, 4)).toEqual(['--die-with-parent', '--new-session', '--unshare-all', '--share-net']);
    const joined = args.join(' ');
    expect(joined).toContain('--ro-bind-try /srv/app /srv/app');
    expect(joined).toContain('--bind /srv/app/uploads /srv/app/uploads');
    expect(joined).not.toContain('--bind /srv/app /srv/app');
    expect(joined).not.toContain('/dev/urandom');
    expect(args.slice(-3)).toEqual(['node', 'pledge', 'start']);
  });

  it('systemd properties mirror the profile', () => {
    const props = systemdProperties(profile);
    expect(props).toContain('ProtectSystem=strict');
    expect(props).toContain('SocketBindAllow=tcp:3000');
    expect(props.find((p) => p.startsWith('SystemCallFilter=~'))).toContain('ptrace');
    expect(props).toContain('ReadWritePaths=/srv/app/uploads /tmp');
  });
});
