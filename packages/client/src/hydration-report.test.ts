// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { parseHydrationError, reportRecoverableError } from './hydration-report';

/** ROADMAP-2 goal 112 (the browser proof is e2e/dev/hydration-overlay.spec.ts). */
const REACT_MESSAGE = [
  "Hydration failed because the server rendered text didn't match the client. As a result this tree will be regenerated on the client. This can happen if a SSR-ed Client Component used:",
  '',
  "- A server/client branch `if (typeof window !== 'undefined')`.",
  "- Variable input such as `Date.now()` or `Math.random()` which changes each time it's called.",
  '',
  'https://react.dev/link/hydration-mismatch',
  '',
  '  <App now="client-10:01">',
  '    <main>',
  '      <h1>',
  '      <Clock now="client-10:01">',
  '        <p id="clock">',
  '+         client-10:01',
  '-         server-10:00',
].join('\n');

describe('parseHydrationError', () => {
  it('reads component, server and client values and the file from React\'s dev report', () => {
    const stack = '\n    at p (<anonymous>)\n    at Clock (http://localhost:3000/app/page.tsx?t=123:4:10)\n    at main (<anonymous>)\n    at App (http://localhost:3000/app/page.tsx:8:3)';
    expect(parseHydrationError(new Error(REACT_MESSAGE), stack)).toMatchObject({
      message: expect.stringMatching(/^Hydration failed/),
      component: 'Clock',
      server: 'server-10:00',
      client: 'client-10:01',
      file: '/app/page.tsx',
      line: 4,
      column: 10,
    });
  });

  it('falls back to the diff for the component, and ignores errors that are not about hydration', () => {
    expect(parseHydrationError(new Error(REACT_MESSAGE))?.component).toBe('Clock');
    expect(parseHydrationError(new Error('boom'))).toBeNull();
    expect(parseHydrationError(null)).toBeNull();
  });

  it('reportRecoverableError sends the report to the overlay in dev', () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('pledge:hydration-error', on);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      reportRecoverableError(new Error(REACT_MESSAGE), { componentStack: '\n    at Clock (http://x/app/page.tsx:1:1)' });
      reportRecoverableError(new Error('unrelated'), {});
    } finally {
      err.mockRestore();
      window.removeEventListener('pledge:hydration-error', on);
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ component: 'Clock', server: 'server-10:00', client: 'client-10:01' });
  });
});
