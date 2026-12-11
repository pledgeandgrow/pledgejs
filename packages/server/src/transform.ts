import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, dirname, basename, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  PLEDGEPACK_DEFAULT_PORT,
  fetchFromPledgepack,
  transformLocally,
  clearTransformCacheDir,
  BoundedLRUMap,
  MAX_TRANSFORM_CACHE_ENTRIES,
  stubAssetImports,
} from 'pledgestack-shared';

const TRANSFORM_CACHE = new BoundedLRUMap<string, string>(MAX_TRANSFORM_CACHE_ENTRIES);

/**
 * Transforms a TypeScript/TSX file to JavaScript using PledgePack's Rust compiler (Oxc).
 *
 * In dev mode, fetches the transformed module from PledgePack's dev server (axum + Oxc),
 * which handles JSX→JS, TS type stripping, CSS transforms, and CJS interop.
 * The transformed JS is written to a temp cache file and returned as a file URL for import().
 *
 * This replaces the previous esbuild-based transformation with PledgePack's native Rust pipeline.
 */
export async function transformFile(
  sourcePath: string,
  isDev: boolean,
  pledgepackPort?: number,
  rootDir?: string,
  hostname?: string,
): Promise<string> {
  const projectRoot = rootDir ?? process.cwd();
  const ext = extname(sourcePath);

  // Handle .mdx files — compile MDX to JSX/JS
  if (ext === '.mdx') {
    return transformMDX(sourcePath, isDev, pledgepackPort, projectRoot, hostname);
  }

  if (ext !== '.ts' && ext !== '.tsx' && ext !== '.jsx' && ext !== '.mjs') {
    return pathToFileURL(sourcePath).href;
  }

  const cacheKey = isDev ? `${sourcePath}:${Date.now()}` : sourcePath;
  const cached = TRANSFORM_CACHE.get(cacheKey);
  if (cached) return cached;

  const port = pledgepackPort ?? PLEDGEPACK_DEFAULT_PORT;

  let transformedCode: string;

  if (isDev && port > 0) {
    transformedCode = stripBrowserHmr(
      await fetchFromPledgepack(sourcePath, port, projectRoot, hostname),
    );
  } else {
    transformedCode = await transformLocally(sourcePath, ext);
  }

  // Node cannot import CSS/asset modules — the transformed file also lives
  // in .pledge-cache/, where relative specifiers wouldn't resolve anyway.
  transformedCode = stubAssetImports(transformedCode);

  const hash = createHash('sha256').update(sourcePath).digest('hex').slice(0, 12);
  const cacheDir = join(dirname(sourcePath), '.pledge-cache');
  const outFileName = basename(sourcePath, ext) + `.${hash}.js`;
  const outPath = join(cacheDir, outFileName);

  await mkdir(cacheDir, { recursive: true });

  if (isDev) {
    const devOutPath = join(cacheDir, basename(sourcePath, ext) + `.${Date.now()}.js`);
    await writeFile(devOutPath, transformedCode, 'utf-8');
    const fileUrl = pathToFileURL(devOutPath).href;
    TRANSFORM_CACHE.set(cacheKey, fileUrl);
    return fileUrl;
  }

  await writeFile(outPath, transformedCode, 'utf-8');
  const fileUrl = pathToFileURL(outPath).href;
  TRANSFORM_CACHE.set(cacheKey, fileUrl);
  return fileUrl;
}

/**
 * Removes the browser-only HMR polyfill PledgePack's dev server prepends to
 * every transformed module. The polyfill registers `import.meta.hot`
 * callbacks on `window`, which doesn't exist when the module is imported
 * for SSR — dev mode loads these modules in Node.
 *
 * The block is dead-coded rather than deleted: replacing the guard keeps the
 * transform byte-identical in shape, and the trailing
 * `if (import.meta.hot) { import.meta.hot.accept(); }` is already a no-op in
 * Node (import.meta.hot is undefined).
 */
function stripBrowserHmr(code: string): string {
  if (!code.includes('// Pledge HMR polyfill')) return code;
  return code.replace('if (!import.meta.hot)', 'if (false)');
}

/**
 * Clears the transform cache directory.
 */
export async function clearTransformCache(dir: string): Promise<void> {
  await clearTransformCacheDir(dir);
  TRANSFORM_CACHE.clear();
}

/**
 * Transforms an .mdx file into a JS module.
 * Uses a lightweight MDX-to-JSX compiler that extracts markdown content
 * and wraps it in a React component.
 */
async function transformMDX(
  sourcePath: string,
  isDev: boolean,
  pledgepackPort?: number,
  _projectRoot?: string,
  _hostname?: string,
): Promise<string> {
  const source = await readFile(sourcePath, 'utf-8');
  const moduleName = basename(sourcePath, '.mdx');
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 8);
  const cacheDir = join(dirname(sourcePath), '.pledge-cache', 'mdx');
  await mkdir(cacheDir, { recursive: true });

  // Check cache
  if (!isDev) {
    const cachedPath = join(cacheDir, `${moduleName}.${hash}.js`);
    if (existsSync(cachedPath)) return pathToFileURL(cachedPath).href;
  }

  // Simple MDX compilation: extract JSX blocks and convert markdown to JSX
  // This is a lightweight compiler — for full MDX support, use the mdxPlugin
  const compiledCode = compileMDX(source, moduleName);

  if (isDev && pledgepackPort) {
    // Unique file name per compile: Node caches ESM imports by URL, so reusing
    // one path would keep serving the first version after the .mdx is edited.
    const devOutPath = join(cacheDir, `${moduleName}.dev.${Date.now()}.js`);
    await writeFile(devOutPath, compiledCode, 'utf-8');
    return pathToFileURL(devOutPath).href;
  }

  const outPath = join(cacheDir, `${moduleName}.mdx.${hash}.js`);
  await writeFile(outPath, compiledCode, 'utf-8');
  return pathToFileURL(outPath).href;
}

/**
 * Lightweight MDX-to-JSX compiler.
 * Converts markdown to HTML elements and preserves embedded JSX.
 * Frontmatter (--- delimited) is stripped from the rendered content and
 * exported as `frontmatter`, honoring config.mdx.frontmatter (default: on).
 */
export function compileMDX(source: string, moduleName: string): string {
  // Extract frontmatter before compiling so --- blocks never render as
  // page content; the parsed data is exported for metadata resolution.
  const fmMatch = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const frontmatter: Record<string, unknown> = {};
  let body = source;
  if (fmMatch) {
    body = source.slice(fmMatch[0].length);
    for (const line of fmMatch[1].split('\n')) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).trim();
      let value: unknown = line.slice(colonIdx + 1).trim();
      if (value === 'true') value = true;
      else if (value === 'false') value = false;
      else if (/^\d+$/.test(value as string)) value = Number(value);
      else if ((value as string).startsWith('[') && (value as string).endsWith(']')) {
        value = (value as string).slice(1, -1).split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      } else {
        value = (value as string).replace(/^["']|["']$/g, '');
      }
      frontmatter[key] = value;
    }
  }

  // Split into lines and process
  const lines = body.split('\n');
  const jsxParts: string[] = [];
  let inJsxBlock = false;
  let jsxBuffer: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    // Handle fenced code blocks
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        inCodeBlock = false;
        jsxParts.push(`</pre></code>`);
      } else {
        inCodeBlock = true;
        const lang = line.trim().slice(3);
        jsxParts.push(`<code><pre data-language="${lang}">`);
      }
      continue;
    }
    if (inCodeBlock) {
      jsxParts.push(line.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
      continue;
    }

    // Handle JSX blocks (lines starting with <)
    if (line.trim().startsWith('<') && !line.trim().startsWith('<img') && !line.trim().startsWith('<a ')) {
      if (!inJsxBlock) {
        inJsxBlock = true;
        jsxBuffer = [];
      }
      jsxBuffer.push(line);
      continue;
    }
    if (inJsxBlock) {
      if (line.trim() === '' || !line.trim().startsWith('<')) {
        jsxParts.push(jsxBuffer.join('\n'));
        jsxBuffer = [];
        inJsxBlock = false;
      } else {
        jsxBuffer.push(line);
        continue;
      }
    }

    // Markdown to JSX conversion
    const trimmed = line.trim();
    if (trimmed.startsWith('# ')) {
      jsxParts.push(`<h1>${trimmed.slice(2)}</h1>`);
    } else if (trimmed.startsWith('## ')) {
      jsxParts.push(`<h2>${trimmed.slice(3)}</h2>`);
    } else if (trimmed.startsWith('### ')) {
      jsxParts.push(`<h3>${trimmed.slice(4)}</h3>`);
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      jsxParts.push(`<li>${trimmed.slice(2)}</li>`);
    } else if (trimmed.startsWith('> ')) {
      jsxParts.push(`<blockquote>${trimmed.slice(2)}</blockquote>`);
    } else if (trimmed === '') {
      // Skip empty lines
    } else {
      // Paragraph — handle inline formatting
      const html = trimmed
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/`(.+?)`/g, '<code>$1</code>')
        .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>');
      jsxParts.push(`<p>${html}</p>`);
    }
  }
  if (inJsxBlock && jsxBuffer.length > 0) {
    jsxParts.push(jsxBuffer.join('\n'));
  }

  const jsxContent = jsxParts.join('\n');

  // The body is HTML produced above (embedded JSX blocks pass through as
  // markup). Passing it as a child string would make React render the tags
  // as literal, escaped text, so inject it as HTML instead.
  return `// Compiled from ${moduleName.replace(/[\r\n]/g, ' ')}.mdx
import { createElement as h } from 'react';

export const frontmatter = ${JSON.stringify(frontmatter)};

function MDXContent(props) {
  return h('div', { className: 'mdx-content', ...props, dangerouslySetInnerHTML: { __html: ${JSON.stringify(jsxContent)} } });
}

MDXContent.__mdx = true;
export default MDXContent;
`;
}
