import type { ReactNode } from 'react';
import type { Block, Inline } from './content-types';

/** External links open normally but send no referrer and get no opener. */
function isExternal(href: string): boolean {
  return /^https?:/.test(href);
}

export function Inlines({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'text': return n.value;
      case 'code': return <code key={i}>{n.value}</code>;
      case 'strong': return <strong key={i}><Inlines nodes={n.children} /></strong>;
      case 'em': return <em key={i}><Inlines nodes={n.children} /></em>;
      case 'br': return <br key={i} />;
      case 'link':
        return isExternal(n.href)
          ? <a key={i} href={n.href} rel="noopener noreferrer"><Inlines nodes={n.children} /></a>
          : <a key={i} href={n.href}><Inlines nodes={n.children} /></a>;
    }
  });
}

function Heading({ depth, id, children }: { depth: number; id: string; children: ReactNode }) {
  const inner = <>{children} <a className="anchor" href={`#${id}`} aria-label="Link to this section">#</a></>;
  switch (depth) {
    case 1: return <h1 id={id}>{children}</h1>;
    case 2: return <h2 id={id}>{inner}</h2>;
    case 3: return <h3 id={id}>{inner}</h3>;
    case 4: return <h4 id={id}>{inner}</h4>;
    default: return <h5 id={id}>{inner}</h5>;
  }
}

/**
 * Renders the Markdown tree as React elements: no HTML strings anywhere, and
 * no inline `style` (the pages' CSP allows only the site's own stylesheet).
 */
export function Blocks({ blocks }: { blocks: Block[] }): ReactNode {
  return blocks.map((b, i) => {
    switch (b.type) {
      case 'heading': return <Heading key={i} depth={b.depth} id={b.id}><Inlines nodes={b.children} /></Heading>;
      case 'paragraph': return <p key={i}><Inlines nodes={b.children} /></p>;
      case 'code':
        return (
          <pre key={i} className="code" data-lang={b.lang || undefined} tabIndex={0}>
            <code>{b.value}</code>
          </pre>
        );
      case 'list': {
        const items = b.items.map((item, j) => <li key={j}><Blocks blocks={item} /></li>);
        return b.ordered ? <ol key={i} start={b.start ?? undefined}>{items}</ol> : <ul key={i}>{items}</ul>;
      }
      case 'table':
        return (
          <div key={i} className="table-wrap" tabIndex={0}>
            <table>
              <thead>
                <tr>{b.head.map((cell, j) => <th key={j} scope="col" className={b.align[j] ? `align-${b.align[j]}` : undefined}><Inlines nodes={cell} /></th>)}</tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>{row.map((cell, j) => <td key={j} className={b.align[j] ? `align-${b.align[j]}` : undefined}><Inlines nodes={cell} /></td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'quote': return <blockquote key={i}><Blocks blocks={b.children} /></blockquote>;
      case 'rule': return <hr key={i} />;
    }
  });
}
