import { Item, MAX_ITEMS, items, jsonError, readJsonObject } from './store';

/** GET /api/items?limit=20&offset=0 — one page of items, newest last. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const limit = clampInt(params.get('limit'), 20, 1, 100);
  const offset = clampInt(params.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER);
  const all = Array.from(items.values());
  return Response.json({ items: all.slice(offset, offset + limit), total: all.length, limit, offset });
}

/** POST /api/items — create an item. Unknown keys and a client-sent `id` are dropped. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = Item.parse(body);
  if (!parsed.ok) return jsonError(422, 'Validation failed', parsed.errors);
  if (items.size >= MAX_ITEMS) return jsonError(507, `The store is full (${MAX_ITEMS} items)`);
  const { name, description, done } = parsed.value;
  const item = { id: crypto.randomUUID(), name, description, done: done ?? false };
  items.set(item.id, item);
  return Response.json(item, { status: 201, headers: { Location: `/api/items/${item.id}` } });
}

function clampInt(value: string | null, fallback: number, min: number, max: number): number {
  const n = value === null ? NaN : Number(value);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback;
}
