/**
 * HTTP response compression with Node's zlib.
 */

import { gzipSync, deflateSync } from 'node:zlib';

/**
 * Compresses a response body based on the Accept-Encoding header.
 * Returns the compressed body and the encoding to set in Content-Encoding
 * (null when the client accepts neither gzip nor deflate).
 */
export function compressResponse(
  body: Buffer | string,
  acceptEncoding: string,
): { body: Buffer; encoding: string | null } {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf-8') : body;

  if (!acceptEncoding) return { body: buf, encoding: null };

  const encodings = acceptEncoding.toLowerCase().split(',').map((e) => e.trim().split(';')[0]);

  // Prefer gzip
  if (encodings.includes('gzip')) {
    return { body: gzipSync(buf, { level: 6 }), encoding: 'gzip' };
  }

  if (encodings.includes('deflate')) {
    return { body: deflateSync(buf, { level: 6 }), encoding: 'deflate' };
  }

  return { body: buf, encoding: null };
}
