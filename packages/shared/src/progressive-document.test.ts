import { describe, it, expect } from 'vitest';
import { progressiveDocument } from './renderer';

// ROADMAP-2 goal 130: the envelope around React's streamed output.
async function drain(stream: ReadableStream<Uint8Array>, parts: string[]) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    parts.push(dec.decode(value));
  }
}

const envelope = { before: (head: string) => `<html><head>${head}</head><body><div id="root">`, after: '</div></body></html>' };

describe('progressiveDocument', () => {
  it('emits the shell at start() and later chunks as they arrive, closing on end()', async () => {
    const doc = progressiveDocument(envelope);
    const parts: string[] = [];
    const done = drain(doc.stream, parts);
    doc.write('<main>shell<template id="B:0"></template></main>');
    expect(parts).toEqual([]);
    doc.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(parts.join('')).toBe('<html><head></head><body><div id="root"><main>shell<template id="B:0"></template></main>');
    doc.write(new TextEncoder().encode('<div hidden id="S:0">slow</div><script>$RC("B:0","S:0")</script>'));
    doc.end();
    await done;
    expect(parts.join('')).toBe('<html><head></head><body><div id="root"><main>shell<template id="B:0"></template></main><div hidden id="S:0">slow</div><script>$RC("B:0","S:0")</script></div></body></html>');
    expect(parts.length).toBeGreaterThanOrEqual(4);
  });

  it('unwraps a root layout that renders <html>: hoists its head and drops its closing tags', async () => {
    const doc = progressiveDocument(envelope);
    const parts: string[] = [];
    const done = drain(doc.stream, parts);
    doc.write('<!DOCTYPE html><html lang="en"><head><title>T</title></head><body><nav>n</nav>');
    doc.start();
    doc.write('<p>late boundary</p>');
    doc.write('</bo');
    doc.write('dy></html>');
    doc.end();
    await done;
    expect(parts.join('')).toBe('<html><head><title>T</title></head><body><div id="root"><nav>n</nav><p>late boundary</p></div></body></html>');
  });

  it('ignores writes after end()', async () => {
    const doc = progressiveDocument(envelope);
    const parts: string[] = [];
    const done = drain(doc.stream, parts);
    doc.start();
    doc.end();
    doc.write('late');
    await done;
    expect(parts.join('')).not.toContain('late');
  });
});
