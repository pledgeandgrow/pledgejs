/**
 * seccomp filter for `pledge start --sandbox`: compiles the profile's denied
 * syscalls (`OsSandboxProfile.syscalls.deny`) into a classic BPF program.
 *
 * Node cannot install a seccomp filter on itself, so the compiled program is
 * handed to bubblewrap (`bwrap --seccomp <fd>`), which loads it before it
 * executes the server. A denied syscall fails with EPERM; a syscall made
 * through another ABI than the native one (32-bit on x86-64, x32) kills the
 * process, because the numbers below would not mean the same thing there.
 *
 * The deny list uses systemd's group names (`@mount`, `@module`, …) so the
 * same list drives `SystemCallFilter=` in a unit file. Groups are expanded
 * here from a fixed table: syscall numbers never change once assigned, and
 * a name this table does not know for an architecture is reported, not
 * silently skipped (`unknown`).
 *
 * Status: the program is generated and checked byte for byte by tests on
 * every platform. Loading it needs Linux with bubblewrap.
 */

export type SeccompArch = 'x64' | 'arm64';

/** systemd syscall groups used by the default profile, as syscall names. */
export const SYSCALL_GROUPS: Readonly<Record<string, readonly string[]>> = {
  '@clock': ['adjtimex', 'clock_adjtime', 'clock_settime', 'settimeofday'],
  '@cpu-emulation': ['modify_ldt'],
  '@debug': ['lookup_dcookie', 'perf_event_open', 'pidfd_getfd', 'ptrace'],
  '@module': ['delete_module', 'finit_module', 'init_module'],
  '@mount': ['chroot', 'fsconfig', 'fsmount', 'fsopen', 'fspick', 'mount', 'mount_setattr', 'move_mount', 'open_tree', 'pivot_root', 'umount2'],
  '@obsolete': ['_sysctl', 'afs_syscall', 'create_module', 'get_kernel_syms', 'getpmsg', 'nfsservctl', 'putpmsg', 'query_module', 'security', 'sysfs', 'tuxcall', 'uselib', 'ustat', 'vserver'],
  '@raw-io': ['ioperm', 'iopl'],
  '@reboot': ['kexec_file_load', 'kexec_load', 'reboot'],
  '@swap': ['swapoff', 'swapon'],
};

/** Names that exist only on some architectures: absent there is expected, not an error. */
const ARCH_SPECIFIC = new Set(['modify_ldt', 'ioperm', 'iopl', '_sysctl', 'afs_syscall', 'create_module', 'get_kernel_syms', 'getpmsg', 'putpmsg', 'query_module', 'security', 'sysfs', 'tuxcall', 'uselib', 'ustat', 'vserver']);

/** Syscall numbers (arch/x86/entry/syscalls/syscall_64.tbl; include/uapi/asm-generic/unistd.h for arm64). */
export const SYSCALL_NUMBERS: Readonly<Record<SeccompArch, Readonly<Record<string, number>>>> = {
  x64: {
    uselib: 134, ustat: 136, sysfs: 139, modify_ldt: 154, pivot_root: 155, _sysctl: 156, adjtimex: 159, chroot: 161,
    settimeofday: 164, mount: 165, umount2: 166, swapon: 167, swapoff: 168, reboot: 169, iopl: 172, ioperm: 173,
    create_module: 174, init_module: 175, delete_module: 176, get_kernel_syms: 177, query_module: 178, nfsservctl: 180,
    getpmsg: 181, putpmsg: 182, afs_syscall: 183, tuxcall: 184, security: 185, lookup_dcookie: 212, clock_settime: 227,
    vserver: 236, kexec_load: 246, add_key: 248, request_key: 249, keyctl: 250, perf_event_open: 298, clock_adjtime: 305,
    process_vm_readv: 310, process_vm_writev: 311, finit_module: 313, kexec_file_load: 320, bpf: 321, execveat: 322,
    userfaultfd: 323, ptrace: 101, open_tree: 428, move_mount: 429, fsopen: 430, fsconfig: 431, fsmount: 432, fspick: 433,
    pidfd_getfd: 438, mount_setattr: 442,
  },
  arm64: {
    lookup_dcookie: 18, umount2: 39, mount: 40, pivot_root: 41, nfsservctl: 42, chroot: 51, kexec_load: 104, init_module: 105,
    delete_module: 106, clock_settime: 112, ptrace: 117, reboot: 142, settimeofday: 170, adjtimex: 171, add_key: 217,
    request_key: 218, keyctl: 219, swapon: 224, swapoff: 225, perf_event_open: 241, clock_adjtime: 266, process_vm_readv: 270,
    process_vm_writev: 271, finit_module: 273, bpf: 280, execveat: 281, userfaultfd: 282, kexec_file_load: 294,
    open_tree: 428, move_mount: 429, fsopen: 430, fsconfig: 431, fsmount: 432, fspick: 433, pidfd_getfd: 438, mount_setattr: 442,
  },
};

const AUDIT_ARCH: Record<SeccompArch, number> = { x64: 0xc000003e, arm64: 0xc00000b7 };

export const SECCOMP_RET_KILL_PROCESS = 0x80000000;
export const SECCOMP_RET_ALLOW = 0x7fff0000;
/** SECCOMP_RET_ERRNO | EPERM */
export const SECCOMP_RET_EPERM = 0x00050001;
/** Bit that marks an x32 syscall number on x86-64. */
const X32_SYSCALL_BIT = 0x40000000;

const BPF_LD_W_ABS = 0x20;
const BPF_JEQ_K = 0x15;
const BPF_JGE_K = 0x35;
const BPF_RET_K = 0x06;

export interface BpfInstruction { code: number; jt: number; jf: number; k: number }

export interface SeccompFilter {
  arch: SeccompArch;
  /** Denied syscalls, by name and number, in program order. */
  denied: Array<{ name: string; nr: number }>;
  /** Names in the deny list that this table has no number for on this architecture. */
  unknown: string[];
  instructions: BpfInstruction[];
  /** The program as an array of `struct sock_filter` (8 bytes each, little-endian): what `bwrap --seccomp` reads. */
  bytes: Uint8Array;
}

/** Expands group names and de-duplicates. Unknown groups throw: a typo must not weaken the filter. */
export function expandSyscalls(deny: readonly string[]): string[] {
  const out = new Set<string>();
  for (const entry of deny) {
    if (entry.startsWith('@')) {
      const group = SYSCALL_GROUPS[entry];
      if (!group) throw new Error(`seccomp: unknown syscall group ${entry}`);
      for (const n of group) out.add(n);
    } else if (/^[a-z_][a-z0-9_]*$/.test(entry)) out.add(entry);
    else throw new Error(`seccomp: invalid syscall name ${JSON.stringify(entry)}`);
  }
  return [...out].sort();
}

/** Node's `process.arch` → the architectures this filter supports, or null. */
export function seccompArch(arch: string = process.arch): SeccompArch | null {
  return arch === 'x64' || arch === 'arm64' ? arch : null;
}

/** Compiles a deny list into a seccomp BPF program for one architecture. Pure. */
export function compileSeccompFilter(deny: readonly string[], arch: SeccompArch): SeccompFilter {
  const numbers = SYSCALL_NUMBERS[arch];
  const denied: Array<{ name: string; nr: number }> = [];
  const unknown: string[] = [];
  for (const name of expandSyscalls(deny)) {
    const nr = numbers[name];
    if (nr !== undefined) denied.push({ name, nr });
    else if (!ARCH_SPECIFIC.has(name)) unknown.push(name);
  }
  denied.sort((a, b) => a.nr - b.nr);

  const ins: BpfInstruction[] = [];
  const push = (code: number, k: number, jt = 0, jf = 0) => ins.push({ code, jt, jf, k: k >>> 0 });
  // seccomp_data: nr at offset 0, arch at offset 4.
  push(BPF_LD_W_ABS, 4);
  push(BPF_JEQ_K, AUDIT_ARCH[arch], 1, 0);
  push(BPF_RET_K, SECCOMP_RET_KILL_PROCESS);
  push(BPF_LD_W_ABS, 0);
  if (arch === 'x64') {
    // x32 calls carry the native arch value but different numbers.
    push(BPF_JGE_K, X32_SYSCALL_BIT, 0, 1);
    push(BPF_RET_K, SECCOMP_RET_KILL_PROCESS);
  }
  for (const { nr } of denied) {
    push(BPF_JEQ_K, nr, 0, 1);
    push(BPF_RET_K, SECCOMP_RET_EPERM);
  }
  push(BPF_RET_K, SECCOMP_RET_ALLOW);
  if (ins.length > 4096) throw new Error('seccomp: program exceeds BPF_MAXINSNS');

  const bytes = new Uint8Array(ins.length * 8);
  const view = new DataView(bytes.buffer);
  ins.forEach((i, n) => {
    view.setUint16(n * 8, i.code, true);
    view.setUint8(n * 8 + 2, i.jt);
    view.setUint8(n * 8 + 3, i.jf);
    view.setUint32(n * 8 + 4, i.k, true);
  });
  return { arch, denied, unknown, instructions: ins, bytes };
}

/**
 * Runs the program on one syscall the way the kernel would, and returns the
 * action. Used by the tests to prove what the bytes do, and by `pledge
 * doctor` to show an operator what a syscall would get.
 */
export function evaluateSeccompFilter(filter: Pick<SeccompFilter, 'bytes'>, call: { arch: number; nr: number }): number {
  const view = new DataView(filter.bytes.buffer, filter.bytes.byteOffset, filter.bytes.byteLength);
  const count = filter.bytes.byteLength / 8;
  let acc = 0;
  for (let pc = 0; pc < count; pc++) {
    const code = view.getUint16(pc * 8, true);
    const jt = view.getUint8(pc * 8 + 2);
    const jf = view.getUint8(pc * 8 + 3);
    const k = view.getUint32(pc * 8 + 4, true);
    if (code === BPF_LD_W_ABS) acc = (k === 0 ? call.nr : k === 4 ? call.arch : 0) >>> 0;
    else if (code === BPF_JEQ_K) pc += acc === k ? jt : jf;
    else if (code === BPF_JGE_K) pc += acc >= k ? jt : jf;
    else if (code === BPF_RET_K) return k;
    else throw new Error(`seccomp: unexpected opcode 0x${code.toString(16)}`);
  }
  throw new Error('seccomp: program fell off the end');
}

export const SECCOMP_AUDIT_ARCH = AUDIT_ARCH;
