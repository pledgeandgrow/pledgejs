import { jsonError } from '../items/store';

/** Every other address under /api: a JSON error, like the rest of the API, not the website's 404 page. */
async function unknown(request: Request): Promise<Response> {
  return jsonError(404, `No such endpoint: ${new URL(request.url).pathname}. GET /api lists them all.`);
}

export { unknown as DELETE, unknown as GET, unknown as PATCH, unknown as POST, unknown as PUT };
