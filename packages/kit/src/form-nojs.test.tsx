/**
 * ROADMAP goal 63 (markup side): the kit <Form> renders a real HTML form that
 * submits without JavaScript — method=post, a same-origin action, hidden
 * CSRF and submission fields. The POST side (urlencoded body → 303 / 403
 * through the request handler) is packages/server/src/forms-without-js.test.ts.
 */
import { unmaskCsrfToken } from 'pledgestack-shared';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { issueCsrfToken, action, formResponse } from './action';
import { Form } from './react';
import { defineSchema, f } from './schema';

const Todo = defineSchema('todos', { id: f.id(), title: f.string({ max: 100 }) });

describe('goal 63: <Form> without JavaScript', () => {
  it('renders method=post, the action path and hidden CSRF + submission fields', () => {
    const { token } = issueCsrfToken();
    const html = renderToStaticMarkup(<Form action="/todos/new" schema={Todo} csrfToken={token} />);
    const formTag = /<form[^>]*>/.exec(html)?.[0] ?? '';
    expect(formTag).toContain('method="post"');
    expect(formTag).toContain('action="/todos/new"');
    // Rendered masked (BREACH): fresh bytes each render, unmasking to the token.
    const rendered = /name="_csrf" value="([^"]+)"/.exec(html)?.[1];
    expect(rendered).toMatch(/^m1\./);
    expect(unmaskCsrfToken(rendered)).toBe(token);
    expect(html).toMatch(/name="_submission" value="[0-9a-f]{32}"/);
    expect(html).toContain('name="title"');
    expect(html).not.toContain('<script');
  });

  it('a plain urlencoded submission is answered with 303 (PRG), or 403 without the token', async () => {
    const { token, setCookie } = issueCsrfToken();
    const cookie = setCookie.split(';')[0];
    const add = action({ name: 'todos.add', input: Todo, audit: false }, async () => ({ id: 't1' }));
    const post = (body: string) => new Request('http://localhost/todos/new', {
      method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    });
    const okReq = post(`_csrf=${token}&title=Milk`);
    const ok = formResponse(await add.handleRequest(okReq), okReq, { redirectTo: '/todos' });
    expect(ok?.status).toBe(303);
    expect(ok?.headers.get('location')).toBe('/todos');
    const badReq = post('title=Milk');
    const bad = await add.handleRequest(badReq);
    expect(bad).toMatchObject({ ok: false, status: 403 });
    expect(formResponse(bad, badReq)).toBeNull();
  });
});
