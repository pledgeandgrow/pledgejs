/** A page's own content as Markdown, for programs that read text (`llms` in the config). */

const SKIP = new Set(['script', 'style', 'template', 'noscript', 'svg', 'nav', 'form', 'button', 'iframe', 'dialog', 'select']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'col', 'embed', 'track']);
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', mdash: '—', ndash: '–', hellip: '…' };

interface El { tag: string; attrs: string; children: Array<El | string> }

const decode = (text: string): string => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
  if (name) return NAMED[String(name).toLowerCase()] ?? all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

const attr = (el: El, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(el.attrs);
  return m ? decode(m[1] ?? m[2] ?? '') : undefined;
};

/** Reads the renderers' output, which closes what it opens; unknown markup is kept as text of its parent. */
function parse(html: string): El {
  const root: El = { tag: '', attrs: '', children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(\/?)([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>|[^<]+|</gi;
  for (let m = token.exec(html); m; m = token.exec(html)) {
    const top = stack[stack.length - 1];
    const tag = m[2]?.toLowerCase();
    if (!tag) {
      if (!m[0].startsWith('<!')) top.children.push(decode(m[0]));
      continue;
    }
    if (m[1]) {
      const at = stack.map((el) => el.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const el: El = { tag, attrs: m[3] ?? '', children: [] };
    top.children.push(el);
    if (tag === 'script' || tag === 'style') {
      const end = html.toLowerCase().indexOf(`</${tag}`, token.lastIndex);
      if (end === -1) break;
      token.lastIndex = end;
    }
    // Deeper than any real page: read on without nesting further.
    if (stack.length < 256 && !VOID.has(tag) && !/\/\s*$/.test(el.attrs)) stack.push(el);
  }
  return root;
}

function find(el: El, tag: string): El | undefined {
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    const found = child.tag === tag ? child : find(child, tag);
    if (found) return found;
  }
  return undefined;
}

const hidden = (el: El) => SKIP.has(el.tag) || /\s(?:hidden|aria-hidden\s*=\s*["']true["'])(?=[\s=/]|$)/i.test(el.attrs);
const plain = (el: El): string => el.children.map((c) => (typeof c === 'string' ? c : plain(c))).join('');
const BLOCK = /^(?:h[1-6]|p|ul|ol|pre|blockquote|table|hr|div|section|article|header|footer|main|aside|figure|figcaption|dl|dt|dd|details|summary|address|body|fieldset)$/;

export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const link = (href: string): string => {
    if (!baseUrl) return href;
    try {
      return new URL(href, baseUrl).href;
    } catch {
      return href;
    }
  };

  const inline = (nodes: Array<El | string>): string => nodes.map((node): string => {
    if (typeof node === 'string') return node.replace(/\s+/g, ' ').replace(/([\\`*_[\]])/g, '\\$1');
    if (hidden(node)) return '';
    const text = inline(node.children);
    const wrap = (mark: string) => (text.trim() ? `${mark}${text.trim()}${mark}` : '');
    switch (node.tag) {
      case 'br': return '\n';
      case 'strong': case 'b': return wrap('**');
      case 'em': case 'i': return wrap('*');
      case 'code': { const code = plain(node); return code.includes('`') ? `\`\` ${code} \`\`` : `\`${code}\``; }
      case 'a': { const href = attr(node, 'href'); return href && text.trim() && !/^\s*javascript:/i.test(href) ? `[${text.trim()}](${link(href)})` : text; }
      case 'img': { const alt = attr(node, 'alt'); return alt ? `![${alt}](${link(attr(node, 'src') ?? '')})` : ''; }
      default: return text;
    }
  }).join('');

  const table = (el: El): string => {
    const rows: string[][] = [];
    const walk = (node: El) => {
      for (const child of node.children) {
        if (typeof child === 'string') continue;
        if (child.tag === 'tr') rows.push(child.children.filter((c): c is El => typeof c !== 'string' && /^t[hd]$/.test(c.tag)).map((c) => inline(c.children).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')));
        else walk(child);
      }
    };
    walk(el);
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (width === 0) return '';
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n');
  };

  const indent = (text: string, by: string) => text.replace(/\n(?=[^\n])/g, `\n${by}`);
  const blocks = (nodes: Array<El | string>): string[] => {
    const out: string[] = [];
    let run: Array<El | string> = [];
    const flush = () => {
      const text = inline(run).replace(/[ \t]*\n[ \t]*/g, '\n').trim();
      if (text) out.push(text);
      run = [];
    };
    for (const node of nodes) {
      if (typeof node === 'string' || !BLOCK.test(node.tag) || hidden(node)) {
        run.push(node);
        continue;
      }
      flush();
      const heading = /^h([1-6])$/.exec(node.tag);
      if (heading) {
        const text = inline(node.children).replace(/\s+/g, ' ').trim();
        if (text) out.push(`${'#'.repeat(Number(heading[1]))} ${text}`);
      } else if (node.tag === 'hr') out.push('---');
      else if (node.tag === 'pre') {
        const code = plain(node).replace(/\n$/, '');
        const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((s) => s.length + 1)));
        out.push(`${fence}\n${code}\n${fence}`);
      } else if (node.tag === 'table') out.push(table(node));
      else if (node.tag === 'blockquote') out.push(blocks(node.children).join('\n\n').replace(/^/gm, '> ').replace(/^> $/gm, '>'));
      else if (node.tag === 'ul' || node.tag === 'ol') {
        const items = node.children.filter((c): c is El => typeof c !== 'string' && c.tag === 'li' && !hidden(c));
        out.push(items.map((li, i) => {
          const mark = node.tag === 'ol' ? `${i + 1}. ` : '- ';
          return mark + indent(blocks(li.children).join('\n'), ' '.repeat(mark.length));
        }).join('\n'));
      } else out.push(...blocks(node.children));
    }
    flush();
    return out.filter(Boolean);
  };

  const root = parse(html);
  const content = blocks((find(root, 'main') ?? find(root, 'body') ?? root).children);
  const title = find(root, 'title');
  if (title && !content.some((b) => b.startsWith('# '))) content.unshift(`# ${plain(title).trim()}`);
  return `${content.join('\n\n')}\n`;
}
