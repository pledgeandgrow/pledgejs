/**
 * Email template preview (ROADMAP-2 goal 172): every template rendered with
 * its sample data, in development.
 *
 * - `renderEmailPreviews(templates)` renders each template with its
 *   `preview` props (subject, text and HTML). A template without sample
 *   data is reported, so a snapshot test over it covers every template.
 * - `emailPreviewRoute(templates)` serves an index and each rendering as a
 *   GET route (404 in production). HTML bodies are shown in a sandboxed
 *   `<iframe srcdoc>` under a CSP that blocks scripts and remote loads.
 */

import { escapeHtml, type EmailTemplate } from './email';

export interface EmailPreview {
  name: string;
  subject: string;
  text: string;
  html?: string;
}

/** Renders every template with its sample props; throws listing templates that have none. */
export function renderEmailPreviews(templates: Record<string, EmailTemplate<never>>): EmailPreview[] {
  const missing = Object.entries(templates).filter(([, t]) => t.preview === undefined).map(([n]) => n);
  if (missing.length) throw new Error(`email templates without preview data: ${missing.join(', ')} (add \`preview: {…}\` to defineEmail)`);
  return Object.keys(templates).sort().map((name) => {
    const t = templates[name] as unknown as EmailTemplate<unknown>;
    const props = t.preview;
    return { name, subject: t.subject(props), text: t.text(props), ...(t.html ? { html: t.html(props) } : {}) };
  });
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'";
const STYLE = 'body{font:14px system-ui,sans-serif;margin:2rem;max-width:60rem}iframe{width:100%;height:28rem;border:1px solid #ccc}pre{white-space:pre-wrap;background:#f6f6f6;padding:1rem}';

function page(title: string, body: string): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style><body>${body}</body></html>`, {
    headers: {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP, 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN',
    },
  });
}

/**
 * GET handler for a dev route such as `app/dev/emails/route.ts`:
 * `export const GET = emailPreviewRoute(mailerTemplates)`.
 * `?template=<name>` shows one template.
 */
export function emailPreviewRoute(templates: Record<string, EmailTemplate<never>>, opts: { basePath?: string } = {}) {
  return async (request: Request): Promise<Response> => {
    if (process.env.NODE_ENV === 'production') return new Response('Not Found', { status: 404 });
    const url = new URL(request.url);
    const base = opts.basePath ?? url.pathname;
    let previews: EmailPreview[];
    try {
      previews = renderEmailPreviews(templates);
    } catch (e) {
      return page('Email previews', `<h1>Email previews</h1><p role="alert">${escapeHtml((e as Error).message)}</p>`);
    }
    const name = url.searchParams.get('template');
    if (!name) {
      const items = previews.map((p) => `<li><a href="${escapeHtml(`${base}?template=${encodeURIComponent(p.name)}`)}">${escapeHtml(p.name)}</a> — ${escapeHtml(p.subject)}</li>`);
      return page('Email previews', `<h1>Email previews (${previews.length})</h1><ul>${items.join('')}</ul>`);
    }
    const p = previews.find((x) => x.name === name);
    if (!p) return new Response('Not Found', { status: 404 });
    // The email HTML runs in a sandbox with no scripts and no network (CSP meta inside srcdoc).
    const doc = p.html ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${p.html}` : '';
    return page(`Email: ${p.name}`, [
      `<p><a href="${escapeHtml(base)}">All templates</a></p>`,
      `<h1>${escapeHtml(p.name)}</h1>`,
      `<p><strong>Subject:</strong> ${escapeHtml(p.subject)}</p>`,
      p.html ? `<h2>HTML</h2><iframe title="HTML body of ${escapeHtml(p.name)}" sandbox="" srcdoc="${escapeHtml(doc)}"></iframe>` : '',
      `<h2>Text</h2><pre>${escapeHtml(p.text)}</pre>`,
    ].join(''));
  };
}
