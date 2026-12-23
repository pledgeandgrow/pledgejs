/**
 * Email (ROADMAP goal 75): typed templates, queueing through `job()`, a dev
 * inbox, and an SMTP transport interface. Nothing here opens a socket: the
 * SMTP transport wraps a client you supply (e.g. nodemailer's transporter).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Queue } from './jobs';
import { withWriteAccess } from './write-access';

export interface EmailMessage {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  template?: string;
}

export interface EmailTransport {
  send(message: EmailMessage): Promise<void>;
}

const ADDRESS_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9.-]{1,253}$/;

/** Escapes text for HTML email bodies. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Tagged template that escapes every interpolation (`html\`<p>Hi ${name}</p>\``). */
export function html(strings: TemplateStringsArray, ...values: unknown[]): string {
  return strings.reduce((out, s, i) => out + s + (i < values.length ? escapeHtml(String(values[i] ?? '')) : ''), '');
}

export interface EmailTemplate<P> {
  subject: (props: P) => string;
  text: (props: P) => string;
  /** Build with the `html` tag so interpolations are escaped. */
  html?: (props: P) => string;
  /**
   * Sample props for the dev preview and snapshot tests (ROADMAP-2 goal
   * 172). Typed as `P` by `defineEmail`; `unknown` here so templates with
   * different props fit one mailer.
   */
  preview?: unknown;
}

export function defineEmail<P>(template: EmailTemplate<P> & { preview?: P }): EmailTemplate<P> {
  return template;
}

function assertHeaderSafe(label: string, v: string): void {
  // CR/LF in a header value is SMTP header injection (Bcc: smuggling).
  if (/[\r\n]/.test(v)) throw new Error(`email ${label} must not contain line breaks`);
}

function assertAddress(a: string): void {
  assertHeaderSafe('address', a);
  if (!ADDRESS_RE.test(a)) throw new Error(`invalid email address: ${JSON.stringify(a)}`);
}

/**
 * In-memory dev inbox; `route()` serves it as an HTML page only when
 * NODE_ENV is `development` or `test` (or `route({ enabled: true })`), and
 * answers 404 otherwise, so an unset or misspelled NODE_ENV on a deployed
 * server never exposes captured mail.
 */
export function devInbox() {
  const messages: EmailMessage[] = [];
  return {
    messages,
    async send(message: EmailMessage) {
      messages.push(message);
      if (messages.length > 500) messages.shift();
    },
    clear() { messages.length = 0; },
    /** GET handler for e.g. `/__pledge/inbox` in `pledge dev`. */
    route(options: { enabled?: boolean } = {}) {
      return async (): Promise<Response> => {
        const env = process.env.NODE_ENV;
        const enabled = options.enabled ?? (env === 'development' || env === 'test');
        if (!enabled) return new Response('Not Found', { status: 404 });
        const items = [...messages].reverse().map((m) => html`<article><h2>${m.subject}</h2><p>To: ${m.to.join(', ')} · From: ${m.from}</p><pre>${m.text}</pre></article>`);
        const body = `<!doctype html><meta charset="utf-8"><title>Dev inbox</title><h1>Dev inbox (${messages.length})</h1>${items.join('')}`;
        return new Response(body, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'", 'cache-control': 'no-store' },
        });
      };
    },
  };
}

/** Writes each message to `<dir>/<id>.eml` (text part) for inspection. */
export function fileTransport(dir: string): EmailTransport {
  return {
    async send(m) {
      const eml = [`From: ${m.from}`, `To: ${m.to.join(', ')}`, `Subject: ${m.subject}`, 'Content-Type: text/plain; charset=utf-8', '', m.text].join('\r\n');
      await withWriteAccess(dir, async () => {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, `${m.id}.eml`), eml, { flag: 'wx' });
      });
    },
  };
}

/** Minimal client interface (matches nodemailer's `transporter.sendMail`). */
export interface SmtpClient {
  sendMail(msg: { from: string; to: string; subject: string; text: string; html?: string; messageId?: string }): Promise<unknown>;
}

export function smtpTransport(client: SmtpClient): EmailTransport {
  return {
    async send(m) {
      await client.sendMail({ from: m.from, to: m.to.join(', '), subject: m.subject, text: m.text, html: m.html, messageId: `<${m.id}@pledgestack>` });
    },
  };
}

export interface MailerOptions<T extends Record<string, EmailTemplate<never>>> {
  from: string;
  transport: EmailTransport;
  templates: T;
  /** When set, `email()` enqueues an `email.send` job instead of sending inline. */
  queue?: Queue;
  retry?: { attempts?: number; baseDelayMs?: number };
}

type PropsOf<T> = T extends EmailTemplate<infer P> ? P : never;

export function createMailer<T extends Record<string, EmailTemplate<never>>>(options: MailerOptions<T>) {
  assertAddress(options.from);
  const render = <K extends keyof T & string>(template: K, to: string | string[], props: PropsOf<T[K]>): EmailMessage => {
    const t = options.templates[template] as unknown as EmailTemplate<PropsOf<T[K]>> | undefined;
    if (!t) throw new Error(`unknown email template "${template}"`);
    const recipients = Array.isArray(to) ? to : [to];
    if (recipients.length === 0 || recipients.length > 50) throw new Error('email needs 1–50 recipients');
    recipients.forEach(assertAddress);
    const subject = t.subject(props);
    assertHeaderSafe('subject', subject);
    return { id: randomUUID(), from: options.from, to: recipients, subject, text: t.text(props), html: t.html?.(props), template };
  };
  const sendJob = options.queue?.job<EmailMessage>('email.send', (m) => options.transport.send(m), {
    attempts: options.retry?.attempts ?? 5,
    baseDelayMs: options.retry?.baseDelayMs ?? 5_000,
  });
  return {
    render,
    /** Renders and sends (or enqueues) a templated email; returns the message id. */
    async email<K extends keyof T & string>(template: K, to: string | string[], props: PropsOf<T[K]>): Promise<string> {
      const message = render(template, to, props);
      if (sendJob) await sendJob.enqueue(message);
      else await options.transport.send(message);
      return message.id;
    },
  };
}
