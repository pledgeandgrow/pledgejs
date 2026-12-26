/**
 * Lightweight MDX-to-JSX compiler.
 * Converts markdown to HTML elements and preserves embedded JSX.
 * Frontmatter (--- delimited) is stripped from the rendered content and
 * exported as `frontmatter`; its `title` and `description` are the page's
 * `metadata`. The module renders with React, or with `render: 'html'` with
 * PledgeJS's own renderer.
 */
export function compileMDX(source: string, moduleName: string, render: 'react' | 'html' = 'react'): string {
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
  const metadata = Object.fromEntries(['title', 'description'].flatMap((key) => (frontmatter[key] === undefined || frontmatter[key] === '' ? [] : [[key, String(frontmatter[key])]])));
  const [imports, markup] = render === 'html'
    ? [
        "import { jsx as h } from 'pledgestack/html/jsx-runtime';\nimport { unsafeHtml } from 'pledgestack/html';",
        `unsafeHtml(${JSON.stringify(jsxContent)}, 'markup of the .mdx file, compiled at build time')`,
      ]
    : ["import { createElement as h } from 'react';", JSON.stringify(jsxContent)];
  return `// Compiled from ${moduleName.replace(/[\r\n]/g, ' ')}.mdx
${imports}

export const frontmatter = ${JSON.stringify(frontmatter)};
export const metadata = ${JSON.stringify(metadata)};

// A page also gets \`params\` and \`searchParams\`: those are not attributes.
function MDXContent({ className = 'mdx-content', id, style } = {}) {
  return h('div', { className, id, style, dangerouslySetInnerHTML: { __html: ${markup} } });
}

MDXContent.__mdx = true;
export default MDXContent;
`;
}
