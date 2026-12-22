import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createMailer, defineEmail, devInbox, fileTransport, html, smtpTransport, type SmtpClient } from './email';
import { createQueue } from './jobs';

const templates = {
  welcome: defineEmail<{ name: string }>({
    subject: (p) => `Welcome, ${p.name}`,
    text: (p) => `Hi ${p.name}!`,
    html: (p) => html`<p>Hi ${p.name}!</p>`,
  }),
};

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('email() (ROADMAP goal 75)', () => {
  it('renders typed templates with escaped HTML into the dev inbox', async () => {
    const inbox = devInbox();
    const mailer = createMailer({ from: 'app@example.com', transport: inbox, templates });
    await mailer.email('welcome', 'ada@example.com', { name: '<script>x</script>' });
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({ to: ['ada@example.com'], subject: 'Welcome, <script>x</script>', template: 'welcome' });
    expect(inbox.messages[0].html).toBe('<p>Hi &lt;script&gt;x&lt;/script&gt;!</p>');
    const page = await inbox.route()();
    expect(page.headers.get('content-security-policy')).toBe("default-src 'none'");
    const body = await page.text();
    expect(body).toContain('Dev inbox (1)');
    expect(body).not.toContain('<script>x');
  });

  it('serves the dev inbox only in development/test or when enabled explicitly (PJK-6)', async () => {
    const inbox = devInbox();
    const prev = process.env.NODE_ENV;
    try {
      for (const env of [undefined, 'production', 'staging', 'prod']) {
        if (env === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = env;
        expect((await inbox.route()()).status, String(env)).toBe(404);
      }
      expect((await inbox.route({ enabled: true })()).status).toBe(200);
      process.env.NODE_ENV = 'development';
      expect((await inbox.route()()).status).toBe(200);
      expect((await inbox.route({ enabled: false })()).status).toBe(404);
    } finally {
      if (prev === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev;
    }
  });

  it('refuses header injection and bad addresses', () => {
    const mailer = createMailer({ from: 'app@example.com', transport: devInbox(), templates });
    expect(() => mailer.render('welcome', 'a@x.io\r\nBcc: victim@x.io', { name: 'x' })).toThrow(/line breaks/);
    expect(() => mailer.render('welcome', 'a@x.io', { name: 'x\r\nBcc: v@x.io' })).toThrow(/line breaks/);
    expect(() => mailer.render('welcome', 'not an address', { name: 'x' })).toThrow(/invalid email/);
    expect(() => createMailer({ from: 'bad', transport: devInbox(), templates })).toThrow();
  });

  it('queues through job() with retries when a queue is configured', async () => {
    let t = 0;
    const queue = createQueue({ now: () => t });
    const sent: string[] = [];
    let failures = 1;
    const smtp: SmtpClient = {
      async sendMail(m) {
        if (failures-- > 0) throw new Error('421 try again');
        sent.push(`${m.to}|${m.subject}|${m.messageId}`);
      },
    };
    const mailer = createMailer({ from: 'app@example.com', transport: smtpTransport(smtp), templates, queue, retry: { baseDelayMs: 1000 } });
    await mailer.email('welcome', ['a@x.io', 'b@x.io'], { name: 'Team' });
    expect(sent).toEqual([]);
    await queue.drain();
    expect(sent).toEqual([]);
    t = 1000; await queue.drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^a@x\.io, b@x\.io\|Welcome, Team\|<[0-9a-f-]+@pledgestack>$/);
  });

  it('file transport writes .eml files for inspection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pledge-mail-'));
    dirs.push(dir);
    const mailer = createMailer({ from: 'app@example.com', transport: fileTransport(dir), templates });
    const id = await mailer.email('welcome', 'ada@example.com', { name: 'Ada' });
    expect(readdirSync(dir)).toEqual([`${id}.eml`]);
    expect(readFileSync(join(dir, `${id}.eml`), 'utf8')).toContain('Subject: Welcome, Ada');
  });
});
