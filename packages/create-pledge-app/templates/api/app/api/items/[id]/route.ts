import { Item, items, jsonError, readJsonObject } from '../store';

// Route handlers receive only the Request: the id comes from the path, and
// only an id this store could have issued (a UUID) is accepted.
const ID_PATH = /^\/api\/items\/([0-9a-f-]{36})\/?$/i;

function itemId(request: Request): string | null {
  return ID_PATH.exec(new URL(request.url).pathname)?.[1] ?? null;
}

/** GET /api/items/:id */
export async function GET(request: Request) {
  const id = itemId(request);
  const item = id ? items.get(id) : undefined;
  return item ? Response.json(item) : jsonError(404, 'Item not found');
}

/** PATCH /api/items/:id — partial update; the id can't be changed. */
export async function PATCH(request: Request) {
  const id = itemId(request);
  const item = id ? items.get(id) : undefined;
  if (!item) return jsonError(404, 'Item not found');
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = Item.parse(body, { partial: true });
  if (!parsed.ok) return jsonError(422, 'Validation failed', parsed.errors);
  const { name, description, done } = parsed.value;
  const updated = {
    ...item,
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
    ...(done !== undefined && { done }),
    updated_at: new Date().toISOString(),
  };
  items.set(item.id, updated);
  return Response.json(updated);
}

/** DELETE /api/items/:id */
export async function DELETE(request: Request) {
  const id = itemId(request);
  if (!id || !items.delete(id)) return jsonError(404, 'Item not found');
  return new Response(null, { status: 204 });
}
