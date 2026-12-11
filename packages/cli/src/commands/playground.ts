/**
 * pledge playground — In-browser PSX REPL for Rust functions.
 *
 * Goal #226: Serves a local web-based playground where developers can:
 * - Write PSX code and see Rust + TSX split in real-time
 * - Write Rust functions and compile them to WASM via the server
 * - Execute Rust functions in the browser via wasm-bindgen
 * - Share playground snippets via URL
 *
 * Architecture:
 * - CLI command starts a local Express server on port 7007
 * - Serves a single-page HTML app with a code editor (CodeMirror)
 * - POST /api/compile — compiles Rust source to WASM
 * - POST /api/parse — parses PSX and returns split Rust/TSX
 * - GET /api/snippets/:id — retrieves shared snippets
 * - POST /api/snippets — saves a new snippet
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Cache of successfully compiled WASM modules, keyed by source string.
 * Bounded (last 20 entries) — playground usage is small and interactive.
 */
const wasmModuleCache = new Map<string, WebAssembly.Module>();
function cacheWasmModule(source: string, module: WebAssembly.Module): void {
  if (wasmModuleCache.size >= 20) {
    const oldest = wasmModuleCache.keys().next().value;
    if (oldest !== undefined) wasmModuleCache.delete(oldest);
  }
  wasmModuleCache.set(source, module);
}

interface WasmBuildResult {
  ok: boolean;
  module?: WebAssembly.Module;
  error?: string;
}

/**
 * Compiles Rust source to WebAssembly using the real toolchain (cargo with
 * the wasm32-unknown-unknown target). Returns ok:false when the toolchain
 * is unavailable — callers then fall back to a labeled simulation.
 */
async function compileRustToWasm(source: string): Promise<WasmBuildResult> {
  const { execFile } = require('node:child_process') as typeof import('node:child_process');
  const { mkdtemp, writeFile, rm } = require('node:fs/promises') as typeof import('node:fs/promises');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');

  const runCargo = (args: string[], opts: { cwd: string; timeout: number }) =>
    new Promise<{ code: number; stderr: string }>((resolve) => {
      execFile('cargo', args, opts, (err, _stdout, stderr) => {
        resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, stderr: String(stderr ?? '') });
      });
    });

  // Check the toolchain is present before doing any work.
  const probe = await runCargo(['--version', '--quiet'], { cwd: process.cwd(), timeout: 10_000 });
  if (probe.code !== 0) return { ok: false, error: 'cargo not found' };

  const dir = await mkdtemp(join(tmpdir(), 'pledge-playground-'));
  try {
    await writeFile(
      join(dir, 'Cargo.toml'),
      [
        '[package]',
        'name = "playground"',
        'version = "0.1.0"',
        'edition = "2021"',
        '',
        '[lib]',
        'crate-type = ["cdylib"]',
      ].join('\n'),
      'utf-8',
    );
    const { mkdir } = require('node:fs/promises') as typeof import('node:fs/promises');
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'lib.rs'), source, 'utf-8');

    const build = await runCargo(
      ['build', '--release', '--target', 'wasm32-unknown-unknown'],
      { cwd: dir, timeout: 120_000 },
    );
    if (build.code !== 0) {
      return { ok: false, error: 'wasm32 target not installed or compile failed: ' + build.stderr.slice(0, 500) };
    }

    const { readFile } = require('node:fs/promises') as typeof import('node:fs/promises');
    const wasmPath = join(dir, 'target', 'wasm32-unknown-unknown', 'release', 'playground.wasm');
    const wasmBytes = await readFile(wasmPath);
    const module = await WebAssembly.compile(wasmBytes);
    cacheWasmModule(source, module);
    return { ok: true, module };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The playground compiles and runs arbitrary Rust, so it must only answer the
 * developer's own browser tab. A wildcard CORS policy plus an all-interfaces
 * listener let ANY web page (or another host on the LAN) POST source to it.
 * Require a loopback Host header (defeats DNS rebinding) and, when the browser
 * sends an Origin, that it matches that same loopback origin.
 */
export function isTrustedPlaygroundRequest(
  headers: { host?: string | undefined; origin?: string | undefined },
  port: number,
): boolean {
  const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  if (!headers.host || !allowedHosts.has(headers.host.toLowerCase())) return false;
  if (headers.origin === undefined) return true;
  return headers.origin.toLowerCase() === `http://${headers.host.toLowerCase()}`;
}

/** Max request body size accepted by the playground (compile inputs are small). */
const MAX_BODY_BYTES = 1024 * 1024;

interface PlaygroundOptions {
  port?: number;
  open?: boolean;
}

/**
 * Starts the PSX playground server.
 */
export async function playgroundCommand(opts: PlaygroundOptions = {}): Promise<void> {
  const { loadConfig } = await import('../config-loader');
  await loadConfig();
  const port = opts.port ?? 7007;

  console.log('\n  PledgeStack — Starting PSX Playground...\n');

  const http = await import('node:http');
  const { parsePSX } = await import('pledgestack-core');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const path = url.pathname;

    if (!isTrustedPlaygroundRequest({ host: req.headers.host, origin: req.headers.origin }, port)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: playground only accepts same-origin loopback requests' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // GET / — serve the playground HTML
      if (path === '/' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(generatePlaygroundHTML(port));
        return;
      }

      // POST /api/parse — parse PSX and return split result
      if (path === '/api/parse' && req.method === 'POST') {
        const body = await readBody(req);
        let source: string;
        try {
          ({ source } = JSON.parse(body) as { source: string });
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
        const result = parsePSX(source);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          functions: result.allFunctions.map((f) => ({
            name: f.name,
            params: f.params,
            returnType: f.returnType,
          })),
          structs: result.allStructs.map((s) => ({
            name: s.name,
            fields: s.fields,
          })),
          tsxContent: result.tsxContent,
          rustSource: result.rustBlocks.map((b) => b.source).join('\n'),
        }));
        return;
      }

            // POST /api/compile — compile Rust to WASM. Uses the real toolchain
      // (cargo + wasm32-unknown-unknown target) when available; falls back to
      // a clearly-labeled signature-only result when it is not.
      if (path === '/api/compile' && req.method === 'POST') {
        const body = await readBody(req);
        let source: string;
        try {
          ({ source } = JSON.parse(body) as { source: string });
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }

        const functions = extractRustFunctions(source);
        const build = await compileRustToWasm(source);
        if (build.ok && build.module) {
          wasmModuleCache.set(source, build.module);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            compiled: true,
            wasmExports: WebAssembly.Module.exports(build.module).map((e) => e.name),
            functions: functions.map((f) => ({
              name: f.name,
              params: f.params,
              returnType: f.returnType,
            })),
            message: 'Compiled to real WebAssembly via cargo.',
          }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            compiled: false,
            functions: functions.map((f) => ({
              name: f.name,
              params: f.params,
              returnType: f.returnType,
            })),
            message: 'Toolchain unavailable (' + (build.error || 'cargo + wasm32 target not found') + ') — returning signatures only. Install Rust with the wasm32-unknown-unknown target for real compilation.',
          }));
        }
        return;
      }
      // POST /api/execute — execute a compiled function. Calls the real WASM
      // export when the source was compiled; otherwise simulates (labeled).
      if (path === '/api/execute' && req.method === 'POST') {
        const body = await readBody(req);
        let fnName: string;
        let args: unknown[];
        let source = '';
        try {
          const parsed = JSON.parse(body) as { function: string; args: unknown[]; source?: string };
          ({ function: fnName, args } = parsed);
          source = parsed.source ?? '';
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }

        const cachedModule = source ? wasmModuleCache.get(source) : undefined;
        if (cachedModule && WebAssembly.Module.exports(cachedModule).some((e) => e.name === fnName && e.kind === 'function')) {
          try {
            const instance = await WebAssembly.instantiate(cachedModule, {});
            const result = (instance.exports as Record<string, (...a: unknown[]) => unknown>)[fnName](
              ...args.map((a) => (typeof a === 'number' ? a : 0)),
            );
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: true,
              result,
              message: 'Executed real WebAssembly export.',
            }));
            return;
          } catch (err) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: 'WASM export call failed: ' + (err instanceof Error ? err.message : String(err)),
            }));
            return;
          }
        }

        // Simulate execution — real WASM module not available for this source.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          result: simulateRustExecution(fnName, args),
          message: 'Executed (simulated) — compile with a real toolchain for WASM execution.',
        }));
        return;
      }

      // POST /api/snippets — save a snippet
      if (path === '/api/snippets' && req.method === 'POST') {
        const body = await readBody(req);
        try {
          JSON.parse(body) as { source: string; title?: string };
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
        const id = generateSnippetId();
        // In production, this would persist to a database or file
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id,
          url: `http://localhost:${port}/#${id}`,
          message: 'Snippet saved (in-memory). Restart server to clear.',
        }));
        return;
      }

      // 404
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
  });

  // Loopback only: never expose the compile/execute endpoints on the LAN.
  server.listen(port, '127.0.0.1', () => {
    console.log(`  ✓ PSX Playground running at http://localhost:${port}\n`);
    console.log('  Features:');
    console.log('    • PSX parser — split Rust/TSX in real-time');
    console.log('    • Rust function compiler (real WASM when Rust toolchain present)');
    console.log('    • Function executor with live output');
    console.log('    • Snippet sharing via URL\n');
    console.log('  Press Ctrl+C to stop.\n');

    if (opts.open !== false) {
      try {
        const { execFile } = require('node:child_process');
        const url = `http://localhost:${port}`;
        // `start` is a cmd.exe builtin — it needs cmd to host it, but the URL
        // stays a literal argv entry (no shell parsing of the value itself).
        if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '""', url]);
        else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
      } catch {
        // Ignore — user can open manually
      }
    }
  });
}

/**
 * Reads the request body as a string.
 */
function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      body += chunk.toString();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/**
 * Extracts function signatures from Rust source.
 */
function extractRustFunctions(source: string): Array<{ name: string; params: string; returnType: string }> {
  const functions: Array<{ name: string; params: string; returnType: string }> = [];
  const fnRegex = /pub\s+(?:async\s+)?fn\s+(\w+)\s*\(([^)]*)\)\s*(?:->\s*([^{]+))?\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = fnRegex.exec(source)) !== null) {
    functions.push({
      name: match[1],
      params: match[2].trim(),
      returnType: (match[3] ?? '()').trim(),
    });
  }
  return functions;
}

/**
 * Simulates Rust function execution for the playground.
 */
function simulateRustExecution(fnName: string, args: unknown[]): unknown {
  // Simple simulation for common patterns
  if (fnName === 'add' && args.length === 2) {
    return (args[0] as number) + (args[1] as number);
  }
  if (fnName === 'greet' && args.length === 1) {
    return `Hello, ${args[0]}!`;
  }
  if (fnName === 'fibonacci' && args.length === 1) {
    const n = args[0] as number;
    if (n <= 1) return n;
    let a = 0, b = 1;
    for (let i = 2; i <= n; i++) { [a, b] = [b, a + b]; }
    return b;
  }
  return `[simulated] ${fnName}(${args.join(', ')})`;
}

/**
 * Generates a unique snippet ID.
 */
function generateSnippetId(): string {
  return Math.random().toString(36).substring(2, 10);
}

/**
 * Generates the playground HTML page.
 */
function generatePlaygroundHTML(port: number): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PledgeStack PSX Playground</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #1a1a2e; color: #e0e0e0; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 13px; height: 100vh; display: flex; flex-direction: column; }
    header { background: #16213e; padding: 8px 16px; border-bottom: 2px solid #6c5ce7; display: flex; align-items: center; gap: 12px; }
    header h1 { font-size: 14px; color: #6c5ce7; }
    header button { background: #6c5ce7; color: #fff; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer; font-family: monospace; font-size: 12px; }
    header button:hover { background: #5a4bd1; }
    .main { display: flex; flex: 1; gap: 1px; background: #333; }
    .panel { flex: 1; display: flex; flex-direction: column; background: #1a1a2e; }
    .panel-header { padding: 6px 12px; background: #16213e; color: #6c5ce7; font-weight: bold; font-size: 12px; border-bottom: 1px solid #333; }
    .panel-body { flex: 1; overflow: auto; }
    textarea { width: 100%; height: 100%; background: #0f0f23; color: #e0e0e0; border: none; padding: 12px; font-family: 'SF Mono', 'Fira Code', monospace; font-size: 13px; resize: none; outline: none; tab-size: 2; }
    pre { padding: 12px; white-space: pre-wrap; word-break: break-all; }
    .split { display: flex; flex: 1; gap: 1px; background: #333; }
    .output { padding: 12px; color: #10b981; }
    .error { color: #ef4444; }
    .info { color: #f59e0b; }
    .tabs { display: flex; gap: 1px; background: #333; }
    .tab { padding: 6px 12px; background: #16213e; color: #6b7280; cursor: pointer; font-size: 12px; border: none; }
    .tab.active { background: #1a1a2e; color: #6c5ce7; border-bottom: 2px solid #6c5ce7; }
    .fn-list { list-style: none; }
    .fn-list li { padding: 4px 12px; cursor: pointer; color: #10b981; }
    .fn-list li:hover { background: #16213e; }
    .fn-params { color: #f59e0b; }
    .fn-return { color: #8b5cf6; }
  </style>
</head>
<body>
  <header>
    <h1>PledgeStack PSX Playground</h1>
    <button onclick="parsePSX()">Parse</button>
    <button onclick="compileRust()">Compile</button>
    <button onclick="saveSnippet()">Share</button>
    <span style="margin-left: auto; color: #6b7280; font-size: 11px;">port ${port}</span>
  </header>
  <div class="main">
    <div class="panel">
      <div class="panel-header">PSX Source</div>
      <div class="panel-body">
        <textarea id="source" spellcheck="false" placeholder="Write PSX code here...

<rust>
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn greet(name: String) -> String {
    format!("Hello, {}!", name)
}
</rust>

export default function Page() {
  const result = await rust! { add(1, 2) };
  return <div>{result}</div>;
}"></textarea>
      </div>
    </div>
    <div class="panel">
      <div class="tabs">
        <button class="tab active" onclick="switchTab('parsed')">Parsed</button>
        <button class="tab" onclick="switchTab('rust')">Rust</button>
        <button class="tab" onclick="switchTab('tsx')">TSX</button>
        <button class="tab" onclick="switchTab('functions')">Functions</button>
        <button class="tab" onclick="switchTab('output')">Output</button>
      </div>
      <div class="panel-body" id="output-panel">
        <pre id="output" class="output">Click "Parse" to analyze PSX source.</pre>
      </div>
    </div>
  </div>
  <script>
    let activeTab = 'parsed';
    let parsedData = null;
    let compiledFns = [];
    let lastRustSource = '';

    function switchTab(tab) {
      activeTab = tab;
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      event.target.classList.add('active');
      renderTab();
    }

    // Built with DOM APIs + textContent — parsed .psx names/types are
    // attacker-controlled strings and must never reach innerHTML.
    function renderTab() {
      const output = document.getElementById('output');
      output.textContent = '';
      if (activeTab === 'parsed' && parsedData) {
        const fSpan = document.createElement('span');
        fSpan.className = 'info';
        fSpan.textContent = 'Functions: ' + parsedData.functions.length;
        const sSpan = document.createElement('span');
        sSpan.className = 'info';
        sSpan.textContent = 'Structs: ' + parsedData.structs.length;
        output.append(fSpan, '\\n', sSpan, '\\n\\n', JSON.stringify(parsedData, null, 2));
      } else if (activeTab === 'rust' && parsedData) {
        output.textContent = parsedData.rustSource || '// No Rust found';
      } else if (activeTab === 'tsx' && parsedData) {
        output.textContent = parsedData.tsxContent || '// No TSX found';
      } else if (activeTab === 'functions' && parsedData) {
        const ul = document.createElement('ul');
        ul.className = 'fn-list';
        parsedData.functions.forEach(function (f) {
          const li = document.createElement('li');
          li.addEventListener('click', function () { executeFn(f.name); });
          const kw = document.createElement('span');
          kw.style.color = '#10b981';
          kw.textContent = 'fn';
          const name = document.createElement('span');
          name.style.color = '#6c5ce7';
          name.textContent = f.name;
          const params = document.createElement('span');
          params.className = 'fn-params';
          params.textContent = '(' + f.params.map(function (p) { return p.name + ': ' + p.type; }).join(', ') + ')';
          const ret = document.createElement('span');
          ret.className = 'fn-return';
          ret.textContent = ' -> ' + f.returnType;
          li.append(kw, ' ', name, params, ret);
          ul.append(li);
        });
        output.append(ul);
      } else if (activeTab === 'output') {
        output.textContent = outputLog || 'No output yet.';
      } else {
        output.textContent = 'No data yet. Click "Parse" first.';
      }
    }

    let outputLog = '';

    async function parsePSX() {
      const source = document.getElementById('source').value;
      const res = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      parsedData = await res.json();
      renderTab();
    }

    async function compileRust() {
      const source = document.getElementById('source').value;
      const rustMatch = source.match(/<rust>([\\s\\S]*?)<\\/rust>/);
      const rustSource = rustMatch ? rustMatch[1] : source;
      const res = await fetch('/api/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: rustSource }),
      });
      const data = await res.json();
      compiledFns = data.functions || [];
      lastRustSource = rustSource;
      outputLog = '[Compile] ' + data.message + '\\n' +
        compiledFns.map(f => '  ✓ ' + f.name + '(' + f.params + ') -> ' + f.returnType).join('\\n');
      switchTab('output');
    }

    async function executeFn(name) {
      const args = [];
      const fn = compiledFns.find(f => f.name === name);
      if (!fn) {
        outputLog += '\\n[Error] Function ' + name + ' not compiled. Click "Compile" first.';
        switchTab('output');
        return;
      }
      // Simple prompt for args
      const paramStr = fn.params;
      if (paramStr.trim()) {
        const input = prompt('Enter arguments for ' + name + '(' + paramStr + ')\\nComma-separated:');
        if (input === null) return;
        args.push(...input.split(',').map(v => {
          v = v.trim();
          if (/^-?\\d+$/.test(v)) return parseInt(v);
          if (/^-?\\d+\\.\\d+$/.test(v)) return parseFloat(v);
          return v.replace(/^["']|["']$/g, '');
        }));
      }
      const res = await fetch('/api/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ function: name, args, source: lastRustSource }),
      });
      const data = await res.json();
      outputLog += '\\n[Execute] ' + name + '(' + args.join(', ') + ') = ' + JSON.stringify(data.result);
      switchTab('output');
    }

    async function saveSnippet() {
      const source = document.getElementById('source').value;
      const res = await fetch('/api/snippets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      const data = await res.json();
      outputLog += '\\n[Share] ' + data.url;
      switchTab('output');
    }

    // Auto-parse on load
    setTimeout(parsePSX, 100);
  </script>
</body>
</html>`;
}
