import { describe, expect, it } from 'vitest';
import { action } from './action';
import { defineSchema, f } from './schema';

/** PJK-3: the 1 MiB form limit holds for chunked bodies with no Content-Length. */
describe('action.handleRequest body limit', () => {
  const Todo = defineSchema('todos', { id: f.id(), title: f.string({ max: 100 }) });
  const add = action({ name: 'todos.limit', input: Todo, audit: false }, async () => ({ id: 't1' }));

  function chunked(type: string, bytes: number): Request {
    const chunk = new TextEncoder().encode('a'.repeat(64 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= bytes) return controller.close();
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    return new Request('http://localhost/todos/new', {
      method: 'POST',
      body: stream,
      headers: { 'content-type': type },
      duplex: 'half',
    } as RequestInit & { duplex: 'half' });
  }

  it('answers 413 for an oversized chunked urlencoded body', async () => {
    const req = chunked('application/x-www-form-urlencoded', 2 * 1024 * 1024);
    expect(req.headers.get('content-length')).toBeNull();
    expect(await add.handleRequest(req)).toMatchObject({ ok: false, status: 413 });
  });

  it('answers 413 for an oversized chunked JSON body', async () => {
    expect(await add.handleRequest(chunked('application/json', 2 * 1024 * 1024))).toMatchObject({ ok: false, status: 413 });
  });

  it('still answers 400 (not 413) for a small malformed body', async () => {
    const req = new Request('http://localhost/todos/new', {
      method: 'POST',
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    });
    expect(await add.handleRequest(req)).toMatchObject({ ok: false, status: 400 });
  });
});
