/** The seccomp filter compiled from the sandbox profile's denied syscalls. */
import { describe, it, expect } from 'vitest';
import { DEFAULT_DENIED_SYSCALLS, osSandboxCommand, osSandboxProfile } from './os-sandbox';
import {
  compileSeccompFilter, evaluateSeccompFilter, expandSyscalls, seccompArch, SECCOMP_AUDIT_ARCH, SECCOMP_RET_ALLOW, SECCOMP_RET_EPERM,
  SECCOMP_RET_KILL_PROCESS, SYSCALL_GROUPS, SYSCALL_NUMBERS,
} from './seccomp';

const X64 = SECCOMP_AUDIT_ARCH.x64;
const ARM64 = SECCOMP_AUDIT_ARCH.arm64;

describe('seccomp filter', () => {
  it('expands systemd group names, and refuses a typo instead of weakening the filter', () => {
    expect(expandSyscalls(['@swap', 'ptrace', 'ptrace'])).toEqual(['ptrace', 'swapoff', 'swapon']);
    expect(() => expandSyscalls(['@mounts'])).toThrow(/unknown syscall group @mounts/);
    expect(() => expandSyscalls(['ptrace; rm -rf'])).toThrow(/invalid syscall name/);
    for (const g of DEFAULT_DENIED_SYSCALLS.filter((d) => d.startsWith('@'))) expect(SYSCALL_GROUPS[g], g).toBeDefined();
  });

  it('pins well-known syscall numbers on both architectures', () => {
    expect(SYSCALL_NUMBERS.x64).toMatchObject({ ptrace: 101, mount: 165, umount2: 166, reboot: 169, init_module: 175, kexec_load: 246, keyctl: 250, perf_event_open: 298, bpf: 321, execveat: 322, userfaultfd: 323 });
    expect(SYSCALL_NUMBERS.arm64).toMatchObject({ umount2: 39, mount: 40, ptrace: 117, reboot: 142, init_module: 105, kexec_load: 104, keyctl: 219, perf_event_open: 241, bpf: 280, execveat: 281, userfaultfd: 282 });
    for (const arch of ['x64', 'arm64'] as const) {
      const nrs = Object.values(SYSCALL_NUMBERS[arch]);
      expect(new Set(nrs).size, `${arch}: two names share a number`).toBe(nrs.length);
    }
  });

  for (const [arch, audit, other] of [['x64', X64, ARM64], ['arm64', ARM64, X64]] as const) {
    describe(arch, () => {
      const profile = osSandboxProfile({ rootDir: '/srv/app', capabilities: ['db'], port: 3000, nodeDir: '/usr/bin' });
      const filter = compileSeccompFilter(profile.syscalls.deny, arch);

      it('knows every syscall of the default profile', () => {
        expect(filter.unknown).toEqual([]);
        expect(filter.denied.length).toBeGreaterThan(30);
        expect(filter.denied.map((d) => d.name)).toEqual(expect.arrayContaining(['ptrace', 'mount', 'bpf', 'kexec_load', 'init_module', 'execveat', 'keyctl']));
      });

      it('denied syscalls get EPERM; everything else is allowed', () => {
        for (const { name, nr } of filter.denied) expect(evaluateSeccompFilter(filter, { arch: audit, nr }), name).toBe(SECCOMP_RET_EPERM);
        const deniedNrs = new Set(filter.denied.map((d) => d.nr));
        // read, write, openat, socket/accept, epoll, mmap, clone, exit_group…: all the server needs.
        for (let nr = 0; nr < 460; nr++) {
          if (!deniedNrs.has(nr)) expect(evaluateSeccompFilter(filter, { arch: audit, nr }), `nr ${nr}`).toBe(SECCOMP_RET_ALLOW);
        }
      });

      it('a call through another ABI kills the process', () => {
        expect(evaluateSeccompFilter(filter, { arch: other, nr: 0 })).toBe(SECCOMP_RET_KILL_PROCESS);
        expect(evaluateSeccompFilter(filter, { arch: 0x40000003 /* i386 */, nr: 26 /* ptrace */ })).toBe(SECCOMP_RET_KILL_PROCESS);
        if (arch === 'x64') expect(evaluateSeccompFilter(filter, { arch: audit, nr: 0x40000000 + 101 })).toBe(SECCOMP_RET_KILL_PROCESS);
      });

      it('is a valid sock_filter array: 8 bytes per instruction, ends in a return, jumps stay inside', () => {
        expect(filter.bytes.byteLength).toBe(filter.instructions.length * 8);
        expect(filter.instructions.at(-1)).toEqual({ code: 0x06, jt: 0, jf: 0, k: SECCOMP_RET_ALLOW });
        filter.instructions.forEach((i, pc) => {
          if (i.code !== 0x15 && i.code !== 0x35) return; // only jumps have targets
          expect(pc + 1 + i.jt).toBeLessThan(filter.instructions.length);
          expect(pc + 1 + i.jf).toBeLessThan(filter.instructions.length);
        });
        // First instruction loads the architecture (offset 4), little-endian.
        expect([...filter.bytes.slice(0, 8)]).toEqual([0x20, 0, 0, 0, 4, 0, 0, 0]);
      });
    });
  }

  it('execveat is denied only when the app has no process grant', () => {
    const without = osSandboxProfile({ rootDir: '/srv/app', capabilities: [], port: 3000, nodeDir: '/usr/bin' });
    const withProcess = osSandboxProfile({ rootDir: '/srv/app', capabilities: ['process'], port: 3000, nodeDir: '/usr/bin' });
    const nr = SYSCALL_NUMBERS.x64.execveat;
    expect(evaluateSeccompFilter(compileSeccompFilter(without.syscalls.deny, 'x64'), { arch: X64, nr })).toBe(SECCOMP_RET_EPERM);
    expect(evaluateSeccompFilter(compileSeccompFilter(withProcess.syscalls.deny, 'x64'), { arch: X64, nr })).toBe(SECCOMP_RET_ALLOW);
  });

  it('reports a syscall it has no number for, and maps process.arch', () => {
    expect(compileSeccompFilter(['ptrace', 'not_a_syscall'], 'x64').unknown).toEqual(['not_a_syscall']);
    expect(compileSeccompFilter(['@raw-io'], 'arm64')).toMatchObject({ unknown: [], denied: [] });
    expect(seccompArch('x64')).toBe('x64');
    expect(seccompArch('arm64')).toBe('arm64');
    expect(seccompArch('riscv64')).toBeNull();
  });

  it('bubblewrap is told to load the filter; landrun is not given a flag it does not have', () => {
    const profile = osSandboxProfile({ rootDir: '/srv/app', capabilities: [], port: 3000, nodeDir: '/usr/bin' });
    const bwrap = osSandboxCommand(profile, { launcher: 'bwrap', path: '/usr/bin/bwrap' }, '/usr/bin/node', ['server.js'], { seccompFd: 3 });
    expect(bwrap.args.slice(0, 2)).toEqual(['--seccomp', '3']);
    expect(bwrap.args.slice(-3)).toEqual(['--', '/usr/bin/node', 'server.js']);
    expect(osSandboxCommand(profile, { launcher: 'bwrap', path: '/usr/bin/bwrap' }, '/usr/bin/node', []).args).not.toContain('--seccomp');
    expect(() => osSandboxCommand(profile, { launcher: 'landrun', path: '/usr/bin/landrun' }, '/usr/bin/node', [], { seccompFd: 3 })).toThrow(/landrun cannot load a seccomp filter/);
  });
});
