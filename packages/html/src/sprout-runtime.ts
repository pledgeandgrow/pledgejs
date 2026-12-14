/**
 * Sprout runtimes: what renders a sprout's first HTML on the server. React
 * is the built-in one and is loaded lazily, so an app whose pages use no
 * React sprout never loads React on the server at all.
 *
 * The React runtime only calls `react-dom/server`'s `renderToString` on props
 * the server itself chose. It never reads a request: no Server Components
 * (Flight) payloads, no server actions.
 */
import type { SproutInfo } from 'pledgestack-shared';

export interface SproutRuntime {
  /** Renders `component` with `props` to an HTML string. */
  renderToString(component: unknown, props: Record<string, unknown>): string | Promise<string>;
}

const runtimes = new Map<string, SproutRuntime>();

/** Registers (or replaces) the runtime for sprouts made with `sprout(…, { runtime: name })`. */
export function registerSproutRuntime(name: string, runtime: SproutRuntime): void {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`registerSproutRuntime: invalid name ${JSON.stringify(name)}`);
  runtimes.set(name, runtime);
}

let reactRuntime: Promise<SproutRuntime> | undefined;

function loadReactRuntime(): Promise<SproutRuntime> {
  reactRuntime ??= (async () => {
    let React: typeof import('react');
    let ReactDOMServer: typeof import('react-dom/server');
    try {
      [React, ReactDOMServer] = await Promise.all([import('react'), import('react-dom/server')]);
    } catch {
      reactRuntime = undefined;
      throw new Error('this page renders a React sprout, but react and react-dom are not installed. Install them, or give the sprout ssr: false.');
    }
    return {
      renderToString(component, props) {
        return ReactDOMServer.renderToString(React.createElement(component as import('react').ComponentType<Record<string, unknown>>, props));
      },
    };
  })();
  return reactRuntime;
}

/** Server HTML for one sprout instance. */
export async function renderSproutHtml(info: SproutInfo, props: Record<string, unknown>): Promise<string> {
  const runtime = runtimes.get(info.runtime) ?? (info.runtime === 'react' ? await loadReactRuntime() : undefined);
  if (!runtime) throw new Error(`sprout ${info.name}: no sprout runtime named ${JSON.stringify(info.runtime)} is registered`);
  return runtime.renderToString(info.component, props);
}
