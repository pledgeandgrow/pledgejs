/** `2026-07-17`: a day without a time, the same in every time zone. */
export function formatDay(day: Date | null | undefined): string {
  return day ? day.toISOString().slice(0, 10) : '—';
}

/** `Jul 17, 2026, 14:05 UTC`: pages are drawn on the server, which does not know the reader's time zone, so it is named. */
export function formatTime(iso: string): string {
  return `${new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'UTC' })} UTC`;
}

/** The badge colour of an order's status. */
export const STATUS_COLOR = { pending: 'yellow', paid: 'green', refunded: 'blue' } as const;

/** `status: paid → refunded` for each changed field of an audit entry. */
export function formatDiff(diff: Record<string, { from: unknown; to: unknown }> | undefined): string {
  return Object.entries(diff ?? {})
    .map(([field, change]) => (change.from === null ? `${field}: ${String(change.to)}` : `${field}: ${String(change.from)} → ${String(change.to)}`))
    .join('; ');
}
