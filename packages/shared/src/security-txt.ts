/**
 * Whether a `security.txt` still names the starter's contact. Published as
 * it is, people who find a hole would report it to an address nobody reads.
 */
export function isPlaceholderSecurityTxt(text: string): boolean {
  return /^Contact:.*\bsecurity@example\.com\b/im.test(text);
}
