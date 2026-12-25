import { f, Money, type Repository, type TenantScope } from 'pledgestack/kit';
import { cookie, cookies } from 'pledgestack/server';
import type { Product, ProductRow } from './schema';

/**
 * The cart cookie holds only `slug:qty` pairs — untrusted input, parsed
 * strictly. Prices always come from the database, never from the client.
 */
const CART_COOKIE = 'cart';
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

/** The cart of the visitor who is asking. */
export function readCart(): Cart {
  return parseCart(cookie(CART_COOKIE, f.string({ max: 2000 })));
}

export function serializeCart(cart: Cart): string {
  return [...cart].slice(0, MAX_LINES).map(([slug, qty]) => `${slug}:${qty}`).join(',');
}

/** Keeps the cart in the browser for a week; an empty one is removed. Call it from a route. */
export function saveCart(cart: Cart): void {
  cookies((jar) => jar.set(CART_COOKIE, serializeCart(cart), { path: '/', sameSite: 'lax', httpOnly: true, maxAge: cart.size > 0 ? 7 * 86400 : 0 }));
}

export function countItems(cart: Cart): number {
  return [...cart.values()].reduce((sum, quantity) => sum + quantity, 0);
}

export interface PricedLine {
  product: ProductRow;
  quantity: number;
  lineTotal: Money;
}

/** The products in the cart, looked up by name: a shop can have more products than one page of a list. */
export async function cartProducts(cart: Cart, products: Repository<typeof Product>, store: TenantScope): Promise<ProductRow[]> {
  const found = await Promise.all([...cart.keys()].map((slug) => products.list(store, { filters: { slug }, pageSize: 1, count: false })));
  return found.flatMap(({ rows }) => rows);
}

/** `changed`: a product is gone, or the stock no longer covers what the cart asks for. */
export function priceCart(cart: Cart, catalog: readonly ProductRow[]): { lines: PricedLine[]; total: Money; changed: boolean } {
  const bySlug = new Map(catalog.map((p) => [p.slug, p]));
  const lines: PricedLine[] = [];
  let changed = false;
  for (const [slug, quantity] of cart) {
    const product = bySlug.get(slug);
    const qty = Math.min(quantity, product?.stock ?? 0);
    if (qty < quantity) changed = true;
    if (product && qty > 0) lines.push({ product, quantity: qty, lineTotal: product.price.mul(qty) });
  }
  return { lines, changed, total: lines.reduce((sum, l) => sum.add(l.lineTotal), Money.zero('USD')) };
}
