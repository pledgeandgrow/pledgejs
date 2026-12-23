/** Byte ranges (RFC 9110 §14): video and audio seek, and downloads resume. */

export interface ByteRange {
  start: number;
  /** Last byte, included. */
  end: number;
}

/**
 * The one range a request asks for; `null` when the whole file must be sent
 * (no header, another unit, several ranges, bad syntax) and `'unsatisfiable'`
 * when it starts past the end of the file (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (match[1] === '') {
    const last = Number(match[2]);
    if (last === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (match[2] !== '' && Number(match[2]) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end };
}

/**
 * Whole seconds, as HTTP dates have. Rounded to milliseconds first, like
 * `Stats.mtime`, which Last-Modified is made from: 1.9997 s is sent as 2 s.
 */
const seconds = (ms: number): number => Math.floor(Math.round(ms) / 1000);

/**
 * `If-Range`: a range may be used only when the client's copy is of this
 * very file. The files' ETags are weak, which never proves that, so only the
 * date counts.
 */
export function rangeStillValid(ifRange: string | undefined, mtimeMs: number): boolean {
  if (ifRange === undefined) return true;
  const date = Date.parse(ifRange);
  return Number.isFinite(date) && seconds(date) === seconds(mtimeMs);
}

/** `If-Modified-Since`: true when the client's copy is still current. */
export function notModifiedSince(header: string | undefined, mtimeMs: number): boolean {
  if (header === undefined) return false;
  const date = Date.parse(header);
  return Number.isFinite(date) && seconds(mtimeMs) <= seconds(date);
}
