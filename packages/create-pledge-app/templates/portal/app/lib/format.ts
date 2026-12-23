/** Names shown for the demo organisations. With real sign-in, read them from your organisations table. */
export const ORG_NAMES: Record<string, string> = { acme: 'Acme', globex: 'Globex' };

export const ROLE_LABEL = { member: 'Member', client_admin: 'Admin', staff: 'Agency staff' } as const;

export const STATUS = {
  active: { label: 'In progress', color: 'blue' },
  review: { label: 'Waiting for your review', color: 'yellow' },
  done: { label: 'Done', color: 'green' },
} as const;

/** `2026-07-17`: a day without a time, the same in every time zone. */
export function formatDay(day: Date | null | undefined): string {
  return day ? day.toISOString().slice(0, 10) : '—';
}

/** `Jul 17, 2026, 14:05 UTC`: pages are drawn on the server, which does not know the reader's time zone, so it is named. */
export function formatTime(iso: string): string {
  return `${new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'UTC' })} UTC`;
}

/** `812 bytes`, `34 KB`, `2.1 MB`. */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
