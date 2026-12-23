// Shared in-memory item store, and the schema every write is checked against.
//
// Both `route.ts` (collection) and `[id]/route.ts` (single item) import this
// SAME module, so a POST is visible to later GET/PATCH/DELETE. In a real
// app, replace the Map with a database: the schema already describes the
// table (`Item.sql`) and validates every request body.
import { defineSchema, f, type InferRow } from 'pledgestack/kit';

export const Item = defineSchema('items', {
  id: f.id(),
  name: f.string({ min: 1, max: 120 }).label('Name'),
  description: f.text({ max: 2_000 }).optional(),
  done: f.boolean().default(false),
});

/** What the API returns: the schema's fields, and times set by the server. */
export type ItemRow = InferRow<typeof Item> & { created_at: string; updated_at: string };

/** The store refuses new items past this many: an unbounded Map is a memory DoS. */
export const MAX_ITEMS = 1_000;

export const items = new Map<string, ItemRow>();

/** A JSON error body: `{ error, fields? }`, the same shape on every route. */
export function jsonError(status: number, error: string, fields?: Record<string, string>, headers?: Record<string, string>): Response {
  return Response.json(fields ? { error, fields } : { error }, { status, headers });
}

/** Read a JSON object body, or the 400 response to send instead. */
export async function readJsonObject(request: Request): Promise<unknown | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON body');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return jsonError(400, 'Body must be a JSON object');
  }
  return body;
}
