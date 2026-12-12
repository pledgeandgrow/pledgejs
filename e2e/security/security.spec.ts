/**
 * ROADMAP goal 93: browser e2e security suite. Proves in a real Chromium
 * that the framework's defaults hold: CSP blocks injected inline code and
 * third-party connections, Trusted Types guard DOM XSS sinks, CSRF stops
 * cross-site and token-less form posts (and same-origin posts work with
 * Post/Redirect/Get), and the framework cookies carry their flags.
 *
 * Fixture: e2e/security/fixture-server.mjs (started by playwright.config.ts).
 */
import { test, expect } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4173);
const APP = `http://localhost:${PORT}`;
const ATTACKER = `http://127.0.0.1:${PORT + 1}`;

test.describe('CSP', () => {
  test('the default policy is enforced: hashed inline script runs, injected inline handler does not', async ({ page }) => {
    const response = await page.goto(`${APP}/home`);
    const csp = response!.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).toMatch(/script-src 'self' 'sha256-/);

    await expect.poll(() => page.evaluate(() => (window as unknown as { __legit?: boolean }).__legit)).toBe(true);
    // Give the broken <img> time to fire onerror (blocked by CSP).
    await page.waitForFunction(() => (document.getElementById('injected') as HTMLImageElement).complete);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned)).toBeUndefined();
    const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
    expect(violations.some((d) => d.startsWith('script-src'))).toBe(true);
  });

  test('connect-src blocks requests to third-party origins (no network needed)', async ({ page }) => {
    await page.goto(`${APP}/home`);
    const outcome = await page.evaluate(() =>
      fetch('https://tracker.example/collect', { mode: 'no-cors' }).then(() => 'sent', () => 'blocked'),
    );
    expect(outcome).toBe('blocked');
    const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
    expect(violations).toContain('connect-src');
  });

  test('identifying headers are absent and the referrer policy is no-referrer', async ({ page }) => {
    const response = await page.goto(`${APP}/home`);
    const h = response!.headers();
    expect(h['x-powered-by']).toBeUndefined();
    expect(h['server']).toBeUndefined();
    expect(h['referrer-policy']).toBe('no-referrer');
  });
});

test.describe('Trusted Types', () => {
  test('raw strings are refused by DOM XSS sinks', async ({ page }) => {
    const response = await page.goto(`${APP}/home`);
    expect(response!.headers()['content-security-policy']).toContain("require-trusted-types-for 'script'");
    const result = await page.evaluate(() => {
      try {
        document.body.innerHTML = '<img src=x onerror=alert(1)>';
        return 'assigned';
      } catch (e) {
        return (e as Error).name;
      }
    });
    expect(result).toBe('TypeError');
  });

  test("only the framework's named policy can be created", async ({ page }) => {
    await page.goto(`${APP}/home`);
    const result = await page.evaluate(() => {
      const tt = (window as unknown as { trustedTypes: { createPolicy(n: string, r: object): unknown } }).trustedTypes;
      let evil = 'created';
      try {
        tt.createPolicy('evil', { createHTML: (s: string) => s });
      } catch {
        evil = 'refused';
      }
      let pledge = 'refused';
      try {
        tt.createPolicy('pledge', { createHTML: (s: string) => s });
        pledge = 'created';
      } catch {
        pledge = 'refused';
      }
      return { evil, pledge };
    });
    expect(result).toEqual({ evil: 'refused', pledge: 'created' });
  });
});

test.describe('CSRF (forms without JavaScript)', () => {
  test.use({ javaScriptEnabled: false });

  test('a same-origin form post with the CSRF token succeeds with Post/Redirect/Get', async ({ page }) => {
    await page.goto(`${APP}/home`);
    await Promise.all([page.waitForURL(`${APP}/done`), page.click('#submit')]);
    await expect(page.locator('#last')).toHaveText('from the browser');
  });

  test('a cross-site form post is refused', async ({ page }) => {
    await page.goto(`${APP}/home`); // victim has a session/token cookie jar
    await page.goto(`${ATTACKER}/`);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${APP}/__pledge__/action`),
      page.click('#attack'),
    ]);
    expect(response.status()).toBe(403);
  });

});

test.describe('CSRF (tampered token)', () => {
  test('a same-origin post with a tampered token is refused', async ({ page }) => {
    await page.goto(`${APP}/home`);
    await page.locator('input[name="_csrf"]').evaluate((el) => el.setAttribute('value', '0'.repeat(64)));
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === `${APP}/__pledge__/action`),
      page.click('#submit'),
    ]);
    expect(response.status()).toBe(403);
  });
});

test.describe('Cookie flags', () => {
  test('framework cookies are HttpOnly + SameSite=Lax and invisible to scripts', async ({ page, context }) => {
    await page.goto(`${APP}/home`);
    const cookies = await context.cookies(APP);
    const actionToken = cookies.find((c) => c.name === 'pledge_at');
    expect(actionToken, 'pledge_at action-token cookie').toBeDefined();
    expect(actionToken!.httpOnly).toBe(true);
    expect(actionToken!.sameSite).toBe('Lax');
    expect(actionToken!.path).toBe('/');
    const csrf = cookies.find((c) => c.name === '__pledge_csrf');
    expect(csrf?.sameSite).toBe('Lax');
    const visible = await page.evaluate(() => document.cookie);
    expect(visible).not.toContain('pledge_at');
    expect(visible).not.toContain('__pledge_csrf');
  });
});

// ROADMAP-2 goal 130: a slow section streams in after the shell, and the
// streamed boundary scripts satisfy the CSP.
test.describe('streaming', () => {
  test('the shell arrives before the slow data, with no CSP violations', async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __violations: string[] }).__violations = [];
      document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __violations: string[] }).__violations.push(`${e.effectiveDirective} ${e.blockedURI}`));
    });
    const cspErrors: string[] = [];
    page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text()); });
    const start = Date.now();
    const res = await page.goto(`${APP}/slow`, { waitUntil: 'commit' });
    expect(res?.status()).toBe(200);
    const csp = res?.headers()['content-security-policy'] ?? '';
    // Streamed boundary scripts run by nonce, not by 'unsafe-inline'.
    const scriptSrc = /script-src ([^;]*)/.exec(csp)?.[1] ?? '';
    expect(scriptSrc).toMatch(/'nonce-[^']+'/);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    await expect(page.locator('#shell')).toHaveText('Orders dashboard');
    const shellAt = Date.now() - start;
    // The slow section is still pending when the shell is on screen.
    await expect(page.locator('#pending')).toBeVisible();
    expect(await page.locator('#slow').count()).toBe(0);
    await expect(page.locator('#slow')).toHaveText('slow widget: 42 orders', { timeout: 10_000 });
    const slowAt = Date.now() - start;
    expect(shellAt).toBeLessThan(slowAt - 700);
    await expect(page.locator('#pending')).toHaveCount(0);
    const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
    expect(violations).toEqual([]);
    expect(cspErrors).toEqual([]);
  });
});
