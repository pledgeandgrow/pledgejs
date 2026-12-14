/**
 * A small Markdown parser for the docs site: the GitHub-flavoured subset the
 * repository's docs use (headings, paragraphs, fenced code, lists, tables,
 * block quotes, rules, inline code, emphasis, links, autolinks). It returns
 * a JSON tree that site/lib/markdown.tsx renders as React elements, so the
 * site never injects HTML strings (no `dangerouslySetInnerHTML`, nothing for
 * `pledge audit` to justify). HTML comments are dropped; other raw HTML is
 * shown as text.
 *
 * Block nodes:  heading {depth, id, children} · paragraph {children} ·
 *               code {lang, value} · list {ordered, start, items: Block[][]} ·
 *               table {align, head: Inline[][], rows: Inline[][][]} ·
 *               quote {children} · rule · include {target} (resolved later)
 * Inline nodes: text {value} · code {value} · strong {children} ·
 *               em {children} · link {href, children} · br
 */

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
export function slugify(text) {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

/** Plain text of inline nodes (for slugs, titles and the table of contents). */
export function inlineText(nodes) {
  return nodes.map((n) => (n.type === 'text' || n.type === 'code' ? n.value : n.children ? inlineText(n.children) : '')).join('');
}

const FENCE = /^(\s{0,3})(`{3,}|~{3,})\s*([\w+-]*)[^`]*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const INCLUDE = /^\s*<!--\s*include:\s*(\S+)\s*-->\s*$/;

/** Splits a table row on unescaped pipes outside code spans. */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') inCode = !inCode;
    if (c === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function startsBlock(line) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) || /^\s*<!--/.test(line);
}

/** Parses Markdown into block nodes. */
export function parseMarkdown(md) {
  return parseBlocks(md.replace(/\r\n?/g, '\n').split('\n'));
}

function parseBlocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { i++; continue; }

    const inc = INCLUDE.exec(line);
    if (inc) { out.push({ type: 'include', target: inc[1] }); i++; continue; }

    // HTML comments (docs-example and tutorial directives) are not content.
    if (/^\s*<!--/.test(line)) {
      while (i < lines.length && !lines[i].includes('-->')) i++;
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[2];
      const indent = fence[1].length;
      const body = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[i])) {
        body.push(lines[i].slice(Math.min(indent, lines[i].length - lines[i].trimStart().length)));
        i++;
      }
      i++;
      out.push({ type: 'code', lang: fence[3] || '', value: body.join('\n') });
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      const children = parseInline(h[2]);
      out.push({ type: 'heading', depth: h[1].length, id: slugify(inlineText(children)), children });
      i++;
      continue;
    }

    if (RULE.test(line)) { out.push({ type: 'rule' }); i++; continue; }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        while (cells.length < head.length) cells.push('');
        rows.push(cells.slice(0, head.length).map(parseInline));
        i++;
      }
      out.push({ type: 'table', align, head: head.map(parseInline), rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && lines[i].trim() !== '') {
        const q = QUOTE.exec(lines[i]);
        body.push(q ? q[1] : lines[i]);
        i++;
      }
      out.push({ type: 'quote', children: parseBlocks(body) });
      continue;
    }

    const li = LIST_ITEM.exec(line);
    if (li) {
      const baseIndent = li[1].length;
      const ordered = /\d/.test(li[2]);
      const items = [];
      let current = null;
      let contentIndent = 0;
      let sawBlank = false;
      while (i < lines.length) {
        const l = lines[i];
        const m = LIST_ITEM.exec(l);
        if (m && m[1].length === baseIndent && /\d/.test(m[2]) === ordered) {
          current = [m[4]];
          items.push({ lines: current, start: Number.parseInt(m[2], 10) });
          contentIndent = m[1].length + m[2].length + Math.max(1, m[3].length);
          sawBlank = false;
          i++;
          continue;
        }
        if (l.trim() === '') { sawBlank = true; current.push(''); i++; continue; }
        const indent = l.length - l.trimStart().length;
        if (indent >= Math.min(contentIndent, baseIndent + 2)) {
          current.push(l.slice(Math.min(indent, contentIndent)));
          sawBlank = false;
          i++;
          continue;
        }
        // Lazy continuation of the item's paragraph.
        if (!sawBlank && !startsBlock(l)) { current.push(l.trim()); i++; continue; }
        break;
      }
      out.push({
        type: 'list',
        ordered,
        start: ordered ? items[0].start : null,
        items: items.map((it) => parseBlocks(it.lines)),
      });
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() !== '' && !(para.length && startsBlock(lines[i])) && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) {
      para.push(lines[i]);
      i++;
    }
    if (!para.length) { para.push(lines[i]); i++; }
    out.push({ type: 'paragraph', children: parseInline(para.map((l) => l.trim()).join('\n')) });
  }
  return out;
}

/** Parses inline Markdown into inline nodes. */
export function parseInline(src) {
  const out = [];
  let text = '';
  const flush = () => { if (text) { out.push({ type: 'text', value: text }); text = ''; } };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|<>~]/.test(src[i + 1])) { text += src[i + 1]; i += 2; continue; }
    if (c === '\n') {
      // A trailing double space or backslash is a hard break; otherwise a space.
      if (text.endsWith('  ')) { text = text.replace(/ +$/, ''); flush(); out.push({ type: 'br' }); } else text += ' ';
      i++;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (src[i + n] === '`') n++;
      const ticks = '`'.repeat(n);
      const end = src.indexOf(ticks, i + n);
      if (end > 0) {
        flush();
        let value = src.slice(i + n, end).replace(/\n/g, ' ');
        if (/^ .* $/.test(value)) value = value.slice(1, -1);
        out.push({ type: 'code', value });
        i = end + n;
        continue;
      }
      text += ticks;
      i += n;
      continue;
    }
    if (c === '<') {
      const auto = /^<(https?:\/\/[^\s>]+)>/.exec(src.slice(i));
      if (auto) { flush(); out.push({ type: 'link', href: auto[1], children: [{ type: 'text', value: auto[1] }] }); i += auto[0].length; continue; }
      const comment = /^<!--[\s\S]*?-->/.exec(src.slice(i));
      if (comment) { i += comment[0].length; continue; }
    }
    if (c === '!' && src[i + 1] === '[') { text += '!'; i++; continue; }
    if (c === '[') {
      const link = matchLink(src, i);
      if (link) {
        flush();
        out.push({ type: 'link', href: link.href, children: parseInline(link.label) });
        i = link.end;
        continue;
      }
    }
    if ((c === '*' || c === '_') && src[i + 1] === c) {
      const end = findClose(src, i + 2, c + c);
      if (end > i + 2) { flush(); out.push({ type: 'strong', children: parseInline(src.slice(i + 2, end)) }); i = end + 2; continue; }
    }
    if (c === '*' || (c === '_' && !/\w/.test(src[i - 1] ?? ''))) {
      const end = findClose(src, i + 1, c);
      if (end > i + 1 && src[i + 1] !== ' ' && (c === '*' || !/\w/.test(src[end + 1] ?? ''))) {
        flush();
        out.push({ type: 'em', children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    text += c;
    i++;
  }
  flush();
  return out;
}

/** Index of the closing delimiter, skipping code spans; -1 if none. */
function findClose(src, from, delim) {
  for (let j = from; j < src.length; j++) {
    if (src[j] === '`') {
      const close = src.indexOf('`', j + 1);
      if (close < 0) return -1;
      j = close;
      continue;
    }
    if (src.startsWith(delim, j) && src[j - 1] !== ' ' && !(delim.length === 1 && src[j + 1] === delim)) return j;
  }
  return -1;
}

/** `[label](href "title")` starting at `i`, with nested brackets in the label. */
function matchLink(src, i) {
  let depth = 0;
  let j = i;
  for (; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === '`') { const close = src.indexOf('`', j + 1); if (close > 0) j = close; continue; }
    if (src[j] === '[') depth++;
    else if (src[j] === ']' && --depth === 0) break;
  }
  if (j >= src.length || src[j + 1] !== '(') return null;
  const close = src.indexOf(')', j + 2);
  if (close < 0) return null;
  const target = src.slice(j + 2, close).trim();
  const href = target.split(/\s+"/)[0].replace(/^<|>$/g, '');
  return { label: src.slice(i + 1, j), href, end: close + 1 };
}
