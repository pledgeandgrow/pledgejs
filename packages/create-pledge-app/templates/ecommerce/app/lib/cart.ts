import { Money } from '@pledgestack/kit';
import type { ProductRow } from './schema';

/**
 * The cart cookie holds only `slug:qty` pairs — untrusted input, parsed
 * strictly. Prices always come from the database, never from the client.
 */
export const CART_COOKIE = 'cart';
const MAX_LINES = 20;

export type Cart = Map<string, number>;

export function parseCart(raw: string | undefined): Cart {
  const cart: Cart = new Map();
  for (const part of (raw ?? '').split(',').slice(0, MAX_LINES)) {
    const m = /^([a-z0-9-]{2,64}):(\d{1,2})$/.exec(part);
    if (m && Number(m[2]) > 0) cart.set(m[1], Math.min(Number(m[2]), 99));
  }
  return cart;
}

export function serializeCart(cart: Cart): string {
  return [...cart].slice(0, MAX_LINES).map(([slug, qty]) => `${slug}:${qty}`).join(',');
}

export interface PricedLine {
  product: ProductRow;
  quantity: number;
  lineTotal: Money;
}

export function priceCart(cart: Cart, catalog: readonly ProductRow[]): { lines: PricedLine[]; total: Money } {
  const bySlug = new Map(catalog.map((p) => [p.slug, p]));
  const lines: PricedLine[] = [];
  for (const [slug, quantity] of cart) {
    const product = bySlug.get(slug);
    if (!product) continue;
    const qty = Math.min(quantity, product.stock);
    if (qty > 0) lines.push({ product, quantity: qty, lineTotal: product.price.mul(qty) });
  }
  return { lines, total: lines.reduce((sum, l) => sum.add(l.lineTotal), Money.zero('USD')) };
}
