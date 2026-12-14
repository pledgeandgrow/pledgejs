/**
 * Display masking for personal data. The framework redacts `.pii()` values
 * in logs and the audit log, but what a page shows is up to the app, so
 * every customer view goes through these helpers unless a reveal grant is
 * active (app/lib/customers.ts). Pure functions: test/masking.test.ts.
 */

const BULLET = '•';

/** `ada.lovelace@example.com` → `a•••@e•••.com` (fixed width: lengths are not disclosed) */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return '—';
  const at = email.lastIndexOf('@');
  if (at < 1) return maskText(email);
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local[0]}${BULLET.repeat(3)}@${host[0] ?? ''}${BULLET.repeat(3)}${tld}`;
}

/** Keeps the last two digits: `+44 20 7946 0958` → `••••••58` */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '—';
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return BULLET.repeat(6);
  return `${BULLET.repeat(6)}${digits.slice(-2)}`;
}

/** First letter of each word: `Ada Lovelace` → `A•• L••` */
export function maskName(name: string | null | undefined): string {
  if (!name) return '—';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `${[...w][0]}${BULLET.repeat(2)}`)
    .join(' ');
}

/** Addresses and other free text: nothing at all. */
export function maskText(value: string | null | undefined): string {
  if (!value) return '—';
  return `${BULLET.repeat(8)} (hidden)`;
}
