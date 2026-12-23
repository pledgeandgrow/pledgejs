/**
 * Browser checks for `pledge dev` on pledgepack's dev server (CONTRACT-V3 §6,
 * ROADMAP-2 goals 113, 114, 118, 119 and 122). Used by e2e-smoke.mjs step 6; can
 * also run alone against a scaffolded app with `pledge dev` already running:
 *
 *   node scripts/dev-e2e-checks.mjs <appDir> <origin>
 *
 * Each check edits the app, waits for the browser to react, and restores the
 * file. Returns a list of { name, ok, detail }.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const COUNTER = `'use client';
import { useState } from 'react';

export function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button id="pledge-e2e-counter" onClick={() => setCount((c) => c + 1)}>
      Count: {count} (v1)
    </button>
  );
}
`;

const SERVER_ONLY = `export const internalToken = 'server-side value';
`;

const BOOM_PAGE = `export default function BoomPage() {
  const data: { items?: string[] } = {};
  return <ul>{data.items!.map((i) => <li key={i}>{i}</li>)}</ul>;
}
`;

/** Adds the Counter to the home page (call before `pledge dev` starts, so its entry is planned). */
export function prepareDevFixture(appDir) {
  const comp = join(appDir, 'app', 'components');
  mkdirSync(comp, { recursive: true });
  writeFileSync(join(comp, 'Counter.tsx'), COUNTER);
  writeFileSync(join(comp, 'internal.server.ts'), SERVER_ONLY);
  mkdirSync(join(appDir, 'app', 'boom'), { recursive: true });
  writeFileSync(join(appDir, 'app', 'boom', 'page.tsx'), BOOM_PAGE);
  const pagePath = join(appDir, 'app', 'page.tsx');
  let page = readFileSync(pagePath, 'utf8');
  if (!page.includes('./components/Counter')) {
    // The template ships no JS (hydration: 'islands'); these checks exercise
    // full-page hydration, Fast Refresh and the overlay, so the fixture page
    // opts back in, as an app page would.
    page = `import { Counter } from './components/Counter';\n\nexport const hydration = 'full';\n${page}`;
    page = page.replace(/(<div className="container[^"]*">)/, '$1\n      <Counter />');
    if (!page.includes('<Counter />')) throw new Error('dev fixture: could not place <Counter /> in app/page.tsx');
    writeFileSync(pagePath, page);
  }
}

async function launch() {
  const { chromium } = await import('@playwright/test');
  for (const opts of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // try the next browser
    }
  }
  throw new Error('no browser for the dev checks (npx playwright install chromium, or set PLEDGE_E2E_NO_BROWSER=1)');
}

// pledgepack may full-reload the page while a check waits (e.g. after a
// build error is fixed). A reload destroys the execution context; retry on
// the new document instead of failing the check.
const isNavigationRace = (e) => /Execution context was destroyed|because of a navigation/i.test(String(e?.message ?? e));

async function retryOnNavigation(page, run, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return await run();
    } catch (e) {
      if (!isNavigationRace(e) || Date.now() > end) throw e;
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
  }
}

const overlayItems = (page) =>
  retryOnNavigation(page, () => page.evaluate(() =>
    [...document.querySelectorAll('#__pledge_dev_overlay__ section')].map((s) => ({
      kind: s.getAttribute('data-pledge-kind'),
      code: s.getAttribute('data-pledge-code'),
      text: s.textContent,
      location: s.querySelector('[data-pledge-location]')?.textContent ?? null,
      frame: s.querySelector('[data-pledge-frame]')?.textContent ?? null,
      docs: s.querySelector('[data-pledge-docs]')?.getAttribute('href') ?? null,
    })),
  ));

/**
 * Wait until the overlay shows an item of `kind` and return it (null on
 * timeout). Showing and reading are two steps, and the page can reload
 * between them (Fast Refresh falls back to a reload when an edit's import is
 * refused): the new page's overlay is empty until its socket replays the
 * diagnostics, so an empty read means wait again, not a failed check.
 */
async function overlayItem(page, kind, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const shown = await waitFor(page, (k) => !!document.querySelector(`#__pledge_dev_overlay__ [data-pledge-kind="${k}"]`), kind, Math.max(1, end - Date.now()));
    if (!shown) return null;
    const item = (await overlayItems(page)).find((i) => i.kind === kind);
    if (item) return item;
  }
  return null;
}

async function waitFor(page, fn, arg, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      await page.waitForFunction(fn, arg, { timeout: Math.max(1, end - Date.now()) });
      return true;
    } catch (e) {
      // A reload mid-wait is not a failed check: wait again on the new page.
      if (!isNavigationRace(e) || Date.now() > end) return false;
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
  }
}

export async function runDevChecks(appDir, origin) {
  const results = [];
  const record = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    console.log(`  ${ok ? '✓' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`);
  };
  const counterPath = join(appDir, 'app', 'components', 'Counter.tsx');
  const original = readFileSync(counterPath, 'utf8');
  const browser = await launch();
  const restore = () => writeFileSync(counterPath, original);
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let navigations = 0;
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) navigations++;
    });
    const requests = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));

    // 113: the page loads the generated entries through pledgepack's dev server.
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    const entries = requests.filter((p) => p.startsWith('/.pledge/gen/client/'));
    const scripts = await page.evaluate(() => [...document.scripts].map((s) => s.getAttribute('src')).filter(Boolean));
    record(
      '113 dev page loads the same generated entries as the build, through pledgepack dev',
      entries.includes('/.pledge/gen/client/runtime.tsx') && entries.some((p) => p.startsWith('/.pledge/gen/client/routes/')) && !scripts.includes('/__pledge__/client.js') && scripts.includes('/__pledge_hmr_client.js'),
      entries.join(', '),
    );
    const hmrUp = await waitFor(page, () => window.__pledge_ws && window.__pledge_ws.readyState === 1, null, 10_000);
    record('113 HMR socket connected through the pledgejs proxy', hmrUp);

    // 114: Fast Refresh keeps state.
    for (let i = 0; i < 3; i++) await page.click('#pledge-e2e-counter');
    const before = await page.textContent('#pledge-e2e-counter');
    const navBefore = navigations;
    writeFileSync(counterPath, original.replace('(v1)', '(v2)'));
    const refreshed = await waitFor(page, () => document.querySelector('#pledge-e2e-counter')?.textContent?.includes('(v2)'));
    const after = await page.textContent('#pledge-e2e-counter');
    record(
      '114 Fast Refresh: editing Counter keeps its state',
      refreshed && before === 'Count: 3 (v1)' && after === 'Count: 3 (v2)' && navigations === navBefore,
      `${before} → ${after}, reloads: ${navigations - navBefore}`,
    );

    // 118: a build error shows in the overlay with a code frame and docs link.
    writeFileSync(counterPath, original.replace('return (', 'return (\n    <div>>>'));
    const build = await overlayItem(page, 'build');
    record(
      '118 overlay: build error with location, code frame and docs link',
      !!build && /Counter\.tsx/.test(build.location ?? '') && !!build.frame && /#build-errors$/.test(build.docs ?? ''),
      build ? `${build.location}` : 'no build item',
    );
    restore();
    const buildCleared = await waitFor(page, () => !document.querySelector('#__pledge_dev_overlay__ [data-pledge-kind="build"]'));
    record('118 overlay: fixing the build error clears it', buildCleared);

    // 119: a policy violation appears as you type (live diagnostics).
    writeFileSync(counterPath, original.replace("import { useState } from 'react';", "import { useState } from 'react';\nimport { internalToken } from './internal.server';\nconsole.log(internalToken.length);"));
    const diag = await overlayItem(page, 'diagnostic', 30_000);
    record(
      '119 live diagnostics: a server-only import from client code shows in the overlay',
      !!diag && /^PP-BND-00\d$/.test(diag.code ?? '') && /#pp-bnd-00\d$/.test(diag.docs ?? ''),
      diag ? `${diag.code}: ${String(diag.text).slice(0, 120)}` : 'no diagnostic item',
    );
    restore();
    const diagCleared = await waitFor(page, () => !document.querySelector('#__pledge_dev_overlay__ [data-pledge-kind="diagnostic"]'), null, 30_000);
    record('119 live diagnostics: removing the violation clears it', diagCleared);

    // 118: a server error shows its source location and code frame.
    const boom = await browser.newPage();
    const res = await boom.goto(`${origin}/boom`, { waitUntil: 'networkidle' });
    const server = await overlayItem(boom, 'server', 10_000);
    record(
      '118 overlay: server error with file:line and code frame',
      res?.status() === 500 && !!server && /app\/boom\/page\.tsx:\d+/.test(server.location ?? '') && /data\.items/.test(server.frame ?? '') && /#server-errors$/.test(server.docs ?? ''),
      server ? `${server.location}` : `status ${res?.status()}, no server item`,
    );
    await boom.close();

    // 122: the Security panel opens from the dev overlay's button and lists
    // every route with its capabilities, permissions, inputs and JS.
    const devtools = await browser.newPage();
    await devtools.goto(`${origin}/`, { waitUntil: 'networkidle' });
    const toggled = await waitFor(devtools, () => !!document.querySelector('#__pledge_devtools_toggle__'), null, 10_000);
    if (toggled) await devtools.click('#__pledge_devtools_toggle__');
    const panelShown = toggled && await waitFor(devtools, () => document.querySelectorAll('#__pledge_security_panel__ [data-pledge-route]').length > 0, null, 10_000);
    const panel = panelShown
      ? await devtools.evaluate(() => ({
        routes: [...document.querySelectorAll('#__pledge_security_panel__ [data-pledge-route]')].map((s) => s.getAttribute('data-pledge-route')),
        current: document.querySelector('#__pledge_security_panel__ [data-pledge-current]')?.getAttribute('data-pledge-route') ?? null,
        fields: [...document.querySelectorAll('#__pledge_security_panel__ [data-pledge-route="/"] [data-pledge-field]')].map((d) => d.getAttribute('data-pledge-field')),
        expanded: document.querySelector('#__pledge_devtools_toggle__')?.getAttribute('aria-expanded'),
      }))
      : null;
    record(
      '122 devtools: the Security panel opens and shows capabilities, permissions, inputs and JS per route',
      !!panel && panel.routes.includes('/') && panel.current === '/' && panel.expanded === 'true'
        && ['capabilities', 'granted', 'ungranted', 'permissions', 'inputs', 'js'].every((f) => panel.fields.includes(f)),
      panel ? `${panel.routes.length} route(s): ${panel.routes.join(', ')}` : 'panel did not open',
    );
    await devtools.close();
    record('dev page raised no uncaught errors', errors.length === 0, errors.join(' | '));
  } finally {
    restore();
    await browser.close();
  }
  return results;
}

/** Removes the fixture files added by prepareDevFixture (the page edit stays). */
export function cleanupDevFixture(appDir) {
  for (const p of [join(appDir, 'app', 'boom')]) if (existsSync(p)) rmSync(p, { recursive: true, force: true });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [appDir, origin] = process.argv.slice(2);
  const results = await runDevChecks(appDir, origin);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
