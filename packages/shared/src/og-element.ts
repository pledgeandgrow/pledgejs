/**
 * Social cards from JSX: turns an element tree (React elements, or the nodes
 * of the HTML renderer) into plain data that the card layout engine reads.
 */

/** Deeper trees are cut, so a self-nesting component cannot exhaust the stack. */
const MAX_ELEMENT_DEPTH = 100;

export function serializeOgElement(element: unknown, depth = 0): unknown {
  if (depth > MAX_ELEMENT_DEPTH) {
    return '[max depth exceeded]';
  }
  if (element === null || element === undefined || typeof element === 'string' || typeof element === 'number') {
    return element;
  }
  // React renders nothing for booleans (`{cond && <X/>}`) — String(false) used
  // to leak a literal "false" into the image.
  if (typeof element === 'boolean') return null;
  if (Array.isArray(element)) {
    return element.map((e) => serializeOgElement(e, depth + 1));
  }
  if (typeof element === 'object') {
    const el = element as { type?: unknown; props?: Record<string, unknown> };
    // Function components are expanded by calling them with their props (they must
    // be pure — hooks are not available here, exactly as with Satori). A component
    // that throws degrades to an empty box rather than failing the whole image.
    if (typeof el.type === 'function') {
      try {
        return serializeOgElement((el.type as (props: Record<string, unknown>) => unknown)(el.props ?? {}), depth + 1);
      } catch {
        return { type: 'div', props: {} };
      }
    }
    // Fragments (React.Fragment is a symbol) contribute only their children.
    if (typeof el.type === 'symbol') {
      return serializeOgElement(el.props?.children, depth + 1);
    }
    return {
      type: typeof el.type === 'string' ? el.type : 'div',
      props: serializeProps(el.props ?? {}, depth + 1),
    };
  }
  return String(element);
}

function serializeProps(props: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children') {
      result.children = serializeOgElement(value, depth);
    } else if (typeof value === 'string' || typeof value === 'number') {
      result[key] = value;
    } else if (typeof value === 'object' && value !== null) {
      result[key] = value;
    }
  }
  return result;
}
