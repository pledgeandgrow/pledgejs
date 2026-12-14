/**
 * Hydration error report (ROADMAP-2 goal 112). React reports a hydration
 * mismatch through `onRecoverableError`; in development its message carries
 * a diff (`+ client` / `- server` lines) and `errorInfo.componentStack`
 * names the component and the module it came from. In dev this turns that
 * into a `pledge:hydration-error` event the dev overlay shows as
 * component, server value, client value and file.
 */

export interface HydrationReport {
  message: string;
  component?: string;
  file?: string;
  line?: number;
  column?: number;
  server?: string;
  client?: string;
  componentStack?: string;
}

const HYDRATION_RE = /hydrat/i;

function firstUserFrame(stack: string): { name: string; file?: string; line?: number; column?: number } | null {
  for (const raw of stack.split('\n')) {
    const line = raw.trim();
    // V8: "at Clock (http://host/app/page.tsx:3:10)"; Firefox/Safari: "Clock@http://host/app/page.tsx:3:10"; React: "in Clock (at page.tsx:3)".
    const m = /^(?:at|in)\s+([A-Za-z_$][\w$.]*)\s*(?:\((?:at\s+)?(.+?)\))?$/.exec(line) ?? /^([A-Za-z_$][\w$.]*)@(.+)$/.exec(line);
    if (!m) continue;
    const name = m[1];
    // Host elements (div, p) and React internals are not components.
    if (!/^[A-Z]/.test(name)) continue;
    const loc = m[2] ? /^(.*?):(\d+):(\d+)$/.exec(m[2]) : null;
    let file = loc ? loc[1] : m[2];
    if (file) {
      try {
        const u = new URL(file);
        file = u.pathname;
      } catch {
        /* already a path */
      }
      file = file.replace(/[?#].*$/, '');
    }
    return { name, file: file || undefined, line: loc ? Number(loc[2]) : undefined, column: loc ? Number(loc[3]) : undefined };
  }
  return null;
}

/** Reads a hydration mismatch out of React's error; null for other errors. */
export function parseHydrationError(error: unknown, componentStack?: string): HydrationReport | null {
  const err = error as { message?: unknown; cause?: { message?: unknown } } | null;
  const text = [err?.message, err?.cause?.message].filter((m): m is string => typeof m === 'string').join('\n');
  if (!HYDRATION_RE.test(text)) return null;
  const lines = text.split('\n');
  const report: HydrationReport = { message: lines[0].trim(), componentStack };
  // React's dev diff: indented tree lines, then "+ client" and "- server".
  // The message also has a "- reason" bullet list before the diff; the diff
  // starts at the first indented tree line ("  <Clock>").
  const diffStart = lines.findIndex((l) => /^\s+<[A-Za-z]/.test(l));
  let lastComponent: string | undefined;
  for (const l of diffStart === -1 ? [] : lines.slice(diffStart)) {
    const tag = /^\s+<([A-Z][\w$.]*)[\s>]/.exec(l);
    if (tag && report.client === undefined && report.server === undefined) lastComponent = tag[1];
    const plus = /^\+\s+(.*\S)\s*$/.exec(l);
    const minus = /^-\s+(.*\S)\s*$/.exec(l);
    if (plus && report.client === undefined) report.client = plus[1];
    if (minus && report.server === undefined) report.server = minus[1];
  }
  const frame = componentStack ? firstUserFrame(componentStack) : null;
  report.component = frame?.name ?? lastComponent;
  if (frame?.file) {
    report.file = frame.file;
    report.line = frame.line;
    report.column = frame.column;
  }
  return report;
}

function isDev(): boolean {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return !(p?.env?.NODE_ENV === 'production');
}

/**
 * `onRecoverableError` for `hydrateRoot`: logs the error and, in dev,
 * sends a hydration mismatch to the overlay.
 */
export function reportRecoverableError(error: unknown, errorInfo?: { componentStack?: string | null }, label = '[pledgestack] React hydration recoverable error:'): void {
  console.error(label, error);
  if (!isDev() || typeof window === 'undefined') return;
  const report = parseHydrationError(error, errorInfo?.componentStack ?? undefined);
  if (report) window.dispatchEvent(new CustomEvent('pledge:hydration-error', { detail: report }));
}
