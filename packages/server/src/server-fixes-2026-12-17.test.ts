/**
 * Bugs 14, 19, 21 (BUGS-2026-12-17).
 */
import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { PledgeConfig } from 'pledgestack-shared';
import { publicCacheControl } from './static-cache';
import { pipeWebStreamToResponse } from './stream-pipe';
import { applySecurityHeaders } from './security-headers';

describe('bug 19: public/ Cache-Control', () => {
  it('immutable only for fingerprinted names', () => {
    expect(publicCacheControl('/srv/public/app.a1b2c3d4.js')).toBe('public, max-age=31536000, immutable');
    expect(publicCacheControl('C:\\public\\img\\logo-0123456789abcdef.png')).toBe('public, max-age=31536000, immutable');
    for (const f of ['/public/logo.png', '/public/favicon.ico', '/public/app.js', '/public/styles.css', '/public/abc123.png']) {
      expect(publicCacheControl(f)).toBe('public, max-age=3600, must-revalidate');
    }
    expect(publicCacheControl('/public/index.html')).toBe('no-cache, must-revalidate');
    expect(publicCacheControl('/public/LICENSE')).toBe('no-cache, must-revalidate');
  });
});

describe('bug 14: client disconnect during backpressure', () => {
  it('stops waiting for drain and cancels the source when the response closes', async () => {
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) { pulls++; c.enqueue(new Uint8Array(16)); },
      cancel() { cancelled = true; },
    });
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      write: () => false, // always backpressured; 'drain' never comes
    }) as unknown as ServerResponse & EventEmitter & { destroyed: boolean };
    const piping = pipeWebStreamToResponse(body, res);
    await new Promise((r) => setTimeout(r, 10));
    res.destroyed = true;
    res.emit('close');
    await expect(piping).resolves.toBe(false);
    expect(cancelled).toBe(true);
    expect(res.listenerCount('drain')).toBe(0);
    expect(pulls).toBeGreaterThan(0);
  });

  it('pipes a whole stream when the client stays', async () => {
    const chunks: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      write(v: Uint8Array) { chunks.push(new TextDecoder().decode(v)); queueMicrotask(() => res.emit('drain')); return false; },
    }) as unknown as ServerResponse & EventEmitter;
    const body = new Response('abc').body!;
    await expect(pipeWebStreamToResponse(body, res)).resolves.toBe(true);
    expect(chunks.join('')).toBe('abc');
  });
});

describe('response head before a streamed body', () => {
  const run = async (body: ReadableStream<Uint8Array>) => {
    const events: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      destroyed: false,
      write(v: Uint8Array) { events.push(new TextDecoder().decode(v)); return true; },
    }) as unknown as ServerResponse & EventEmitter;
    const done = pipeWebStreamToResponse(body, res, (length) => events.push(`head ${length}`));
    return { events, done };
  };

  it('has the length when one chunk is the whole body, or there is none', async () => {
    const one = await run(new Response('abc').body!);
    await one.done;
    expect(one.events).toEqual(['head 3', 'abc']);
    const none = await run(new ReadableStream({ start(c) { c.close(); } }));
    await none.done;
    expect(none.events).toEqual(['head 0']);
  });

  it('does not hold back the first chunk of a slow stream', async () => {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    const slow = await run(new ReadableStream({ start(c) { push = c; } }));
    push.enqueue(new TextEncoder().encode('first'));
    await new Promise((r) => setTimeout(r, 20));
    expect(slow.events).toEqual(['head undefined', 'first']);
    push.enqueue(new TextEncoder().encode('second'));
    push.close();
    await slow.done;
    expect(slow.events).toEqual(['head undefined', 'first', 'second']);
  });

  it('sends the head once when the stream fails, before or after its first chunk', async () => {
    const before = await run(new ReadableStream({ start(c) { c.error(new Error('no')); } }));
    await expect(before.done).rejects.toThrow('no');
    expect(before.events).toEqual(['head undefined']);
    let n = 0;
    const after = await run(new ReadableStream({ pull(c) { if (n++) c.error(new Error('no')); else c.enqueue(new TextEncoder().encode('a')); } }));
    await expect(after.done).rejects.toThrow('no');
    expect(after.events.filter((e) => e.startsWith('head'))).toHaveLength(1);
  });
});

describe('bug 21: non-nonce CSP honours scriptSrc/connectSrc/allowEval', () => {
  it('adds the extras to the hash/unsafe-inline branch', () => {
    const config = { rootDir: '/', appDir: 'app' } as unknown as PledgeConfig;
    const csp = applySecurityHeaders({}, config, false, {
      allowEval: true,
      scriptSrc: ['http://localhost:5173'],
      connectSrc: ['ws://localhost:5173'],
    })['Content-Security-Policy'];
    expect(csp).toMatch(/script-src 'self' 'unsafe-inline' 'unsafe-eval' http:\/\/localhost:5173;/);
    expect(csp).toContain("connect-src 'self' ws://localhost:5173;");
    const plain = applySecurityHeaders({}, config, false, {})['Content-Security-Policy'];
    expect(plain).toContain("script-src 'self' 'unsafe-inline';");
    expect(plain).toContain("connect-src 'self';");
  });
});
