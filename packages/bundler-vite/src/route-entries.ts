/** Source files under app/ that could be build entries — not tests, stories or declarations. */
export const ENTRY_FILE = /\.(?:[cm]?[jt]sx?)$/;
export const NON_ENTRY_FILE = /\.(?:d\.[cm]?ts|(?:test|spec|stories)\.[cm]?[jt]sx?)$/;

/** Whether a file name under app/ is a candidate build entry (`head.ts` yes, `x.d.ts` no). */
export function isEntrySourceFile(name: string): boolean {
  return ENTRY_FILE.test(name) && !NON_ENTRY_FILE.test(name);
}
