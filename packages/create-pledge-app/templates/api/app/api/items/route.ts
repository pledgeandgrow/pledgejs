import { applyQuery, pageLinks, parseListQuery } from './query';
import { Item, MAX_ITEMS, items, jsonError, readJsonObject, type ItemRow } from './store';

/** GET /api/items?limit=20&offset=0&done=false&q=text&sort=-created_at — one page of items. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = parseListQuery(url.searchParams);
  if (!query.ok) return jsonError(422, 'Invalid query', query.errors);
  const { limit, offset } = query.value;
  const found = applyQuery(Array.from(items.values()), query.value);
  const link = pageLinks(url, query.value, found.length);
  return Response.json(
    { items: found.slice(offset, offset + limit), total: found.length, limit, offset },
    { headers: link ? { Link: link } : {} },
  );
}

/** POST /api/items — create an item. Unknown keys, a client-sent `id` and times are dropped. */
export async function POST(request: Request) {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = Item.parse(body);
  if (!parsed.ok) return jsonError(422, 'Validation failed', parsed.errors);
  if (items.size >= MAX_ITEMS) return jsonError(507, `The store is full (${MAX_ITEMS} items)`);
  const { name, description, done } = parsed.value;
  const now = new Date().toISOString();
  const item: ItemRow = { id: crypto.randomUUID(), name, description, done: done ?? false, created_at: now, updated_at: now };
  items.set(item.id, item);
  return Response.json(item, { status: 201, headers: { Location: `/api/items/${item.id}` } });
}
