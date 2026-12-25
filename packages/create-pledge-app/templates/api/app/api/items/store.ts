// Shared in-memory item store, and the schema every write is checked against.
//
// Both `route.ts` (collection) and `[id]/route.ts` (single item) import this
// SAME module, so a POST is visible to later GET/PATCH/DELETE. In a real
// app, replace the Map with a database: the schema already describes the
// table (`Item.sql`) and validates every request body.
import { defineSchema, f, type InferRow } from 'pledgestack/kit';
import { safeValidate, untrusted, type ValidationOutcome } from 'pledgestack/server';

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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read a JSON object body, or the 400 response to send instead. Its fields are checked by `Item.parse()`. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  let body: ValidationOutcome<Record<string, unknown>>;
  try {
    body = safeValidate(isObject, untrusted(await request.json()));
  } catch {
    return jsonError(400, 'Invalid JSON body');
  }
  return body.ok ? body.value : jsonError(400, 'Body must be a JSON object');
}
