/**
 * ROADMAP-2 goal 134: an interrupted upload resumes in a real browser.
 * A small Node server runs the kit's `createResumableUploads` handler
 * (packages/kit/dist — run `pnpm build:packages` first) and drops the
 * connection on the third chunk; the page's `uploadFile()` fails, then a
 * second call continues from the server's offset and the stored file is
 * byte-identical. Drag-and-drop feeds the file through `<DropZone>`.
 */
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(__dirname, '../..').replace(/\\/g, '/');

const PAGE_ENTRY = `
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DropZone, useUpload } from '@pledgestack/kit/react';
function App() {
  const u = useUpload({ endpoint: '/uploads' });
  const [log, setLog] = useState([]);
  window.__upload = u;
  return h('main', null,
    h(DropZone, { onFiles: (files) => { setLog((l) => [...l, files[0].name]); u.upload(files[0]); }, label: 'Drop a photo' }),
    h('progress', { id: 'progress', max: 100, value: u.percent }),
    h('p', { id: 'status' }, u.pending ? 'uploading' : u.error ? 'failed: ' + (u.error.message || u.error) : u.result ? 'done: ' + u.result.key : 'idle'),
    h('p', { id: 'dropped' }, log.join(',')),
    h('button', { id: 'resume', onClick: () => u.resume() }, 'Resume'),
  );
}
createRoot(document.getElementById('app')).render(h(App));
`;

let server: Server;
let origin = '';
const state = { patches: 0, failOn: 3, down: false, bytesIn: 0, stored: new Map<string, Uint8Array>() };

test.beforeAll(async () => {
  const kit = await import(pathToFileURL(`${root}/packages/kit/dist/index.js`).href);
  const storage = kit.memoryStorage();
  state.stored = storage.objects;
  const uploads = kit.createResumableUploads({ uploader: kit.createUploader({ storage, maxBytes: 10_000_000 }), chunkSize: 128 * 1024 });
  const bundle = await build({
    stdin: { contents: PAGE_ENTRY, resolveDir: `${root}/packages/kit`, loader: 'js' },
    bundle: true, format: 'iife', write: false, minify: true, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { '@pledgestack/kit/react': `${root}/packages/kit/src/react.tsx` },
    jsx: 'automatic',
  });
  const js = bundle.outputFiles[0].text;
  server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><body><div id="app"></div><script src="/app.js"></script></body></html>');
      return;
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(js);
      return;
    }
    if (req.method === 'PATCH' && ++state.patches === state.failOn) state.down = true;
    if (state.down) {
      // The network is down from the third chunk on (the browser's own retry fails too).
      req.socket.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.method === 'PATCH') state.bytesIn += body.length;
    const request = new Request(`${origin}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
    const r: Response = await uploads.handle(request, { owner: 'e2e-user' });
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  const addr = server.address() as { port: number };
  origin = `http://127.0.0.1:${addr.port}`;
});

test.afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

test('an interrupted upload resumes from the server offset (drag and drop, progress)', async ({ page }) => {
  await page.goto(`${origin}/`);
  const size = 700_000;
  // A PNG-signed file, dropped onto the zone.
  await page.evaluate((n) => {
    const b = new Uint8Array(n);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    for (let i = 12; i < n; i++) b[i] = (i * 31) & 0xff;
    const dt = new DataTransfer();
    dt.items.add(new File([b], 'holiday.png', { type: 'image/png' }));
    const zone = document.querySelector('[data-pledge-dropzone]')!;
    zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, size);
  await expect(page.locator('#dropped')).toHaveText('holiday.png');
  await expect(page.locator('#status')).toContainText('failed', { timeout: 15_000 });
  const before = await page.locator('#progress').getAttribute('value');
  expect(Number(before)).toBeGreaterThan(0);
  expect(Number(before)).toBeLessThan(100);
  expect(state.bytesIn).toBe(2 * 128 * 1024);

  state.down = false;
  await page.click('#resume');
  await expect(page.locator('#status')).toContainText('done: ', { timeout: 15_000 });
  await expect(page.locator('#progress')).toHaveAttribute('value', '100');
  // Only the missing bytes were sent the second time.
  expect(state.bytesIn).toBe(size);
  const key = (await page.locator('#status').textContent())!.replace('done: ', '');
  const stored = state.stored.get(key)!;
  const expected = new Uint8Array(size);
  expected.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  for (let i = 12; i < size; i++) expected[i] = (i * 31) & 0xff;
  expect(createHash('sha256').update(stored).digest('hex')).toBe(createHash('sha256').update(expected).digest('hex'));
});
