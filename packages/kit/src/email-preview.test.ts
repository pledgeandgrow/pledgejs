import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMailer, defineEmail, devInbox, html } from './email';
import { emailPreviewRoute, renderEmailPreviews } from './email-preview';
import { notificationEmail } from './notifications';

afterEach(() => { vi.unstubAllEnvs(); });

/** Every template the kit ships. A new one without `preview` data fails here. */
const KIT_TEMPLATES = { notification: notificationEmail };

const appTemplates = {
  welcome: defineEmail<{ name: string }>({
    subject: (p) => `Welcome, ${p.name}`,
    text: (p) => `Hi ${p.name}`,
    html: (p) => html`<p>Hi ${p.name}</p>`,
    preview: { name: '<Ada & "Co">' },
  }),
  plain: defineEmail<{ code: string }>({ subject: () => 'Your code', text: (p) => `Code: ${p.code}`, preview: { code: '123456' } }),
};

describe('email template preview (ROADMAP-2 goal 172)', () => {
  it('snapshot: every kit template rendered with its sample data', () => {
    for (const preview of renderEmailPreviews(KIT_TEMPLATES)) {
      expect(preview, preview.name).toMatchSnapshot(preview.name);
    }
  });

  it('renders app templates (escaped) and refuses templates without sample data', () => {
    expect(renderEmailPreviews(appTemplates)).toEqual([
      { name: 'plain', subject: 'Your code', text: 'Code: 123456' },
      { name: 'welcome', subject: 'Welcome, <Ada & "Co">', text: 'Hi <Ada & "Co">', html: '<p>Hi &lt;Ada &amp; &quot;Co&quot;&gt;</p>' },
    ]);
    const noSample = { a: defineEmail<{ x: string }>({ subject: () => 's', text: () => 't' }) };
    expect(() => renderEmailPreviews(noSample)).toThrow(/without preview data: a/);
    // The same templates still feed a mailer.
    expect(createMailer({ from: 'app@example.com', transport: devInbox(), templates: appTemplates }).render('plain', 'u@example.com', { code: '1' }).text).toBe('Code: 1');
  });

  it('serves an index and each template in a sandboxed iframe, in development only', async () => {
    const route = emailPreviewRoute(appTemplates);
    const index = await route(new Request('http://localhost/dev/emails'));
    expect(index.headers.get('content-security-policy')).toContain("default-src 'none'");
    const body = await index.text();
    expect(body).toContain('Email previews (2)');
    expect(body).toContain('href="/dev/emails?template=welcome"');
    expect(body).toContain('Welcome, &lt;Ada &amp; &quot;Co&quot;&gt;');

    const one = await (await route(new Request('http://localhost/dev/emails?template=welcome'))).text();
    expect(one).toContain('sandbox=""');
    expect(one).toContain('srcdoc="&lt;meta http-equiv=&quot;Content-Security-Policy&quot;');
    expect(one).not.toContain('<p>Hi');
    expect((await route(new Request('http://localhost/dev/emails?template=nope'))).status).toBe(404);

    const broken = await (await emailPreviewRoute({ a: defineEmail<{ x: string }>({ subject: () => 's', text: () => 't' }) })(new Request('http://localhost/e'))).text();
    expect(broken).toContain('without preview data: a');

    vi.stubEnv('NODE_ENV', 'production');
    expect((await route(new Request('http://localhost/dev/emails'))).status).toBe(404);
  });
});
