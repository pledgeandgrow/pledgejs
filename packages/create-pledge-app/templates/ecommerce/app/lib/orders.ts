/** Orders this browser placed: an httpOnly cookie of order ids (untrusted, parsed strictly). */
export const ORDERS_COOKIE = 'orders';

export function parseOrderIds(raw: string | undefined): string[] {
  return (raw ?? '').split(',').filter((id) => /^[A-Za-z0-9-]{1,64}$/.test(id)).slice(0, 10);
}
