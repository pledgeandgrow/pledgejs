/**
 * Sprouts: PledgeStack's interactive components (docs/design/html-renderer-and-sprouts.md).
 *
 * A sprout renders on the server as HTML inside `<pledge-sprout>` and grows
 * into a live component in the browser. This module is the contract the
 * server renderer (`pledgestack-html`) and the browser runtime
 * (`pledgestack-client`'s `sprout()` / `mountSprout()`) share; it has no
 * React dependency.
 *
 * What a sprout guarantees beyond a plain island:
 * - its props are checked before they reach the page (JSON data only: no
 *   functions, class instances, secrets or cycles), with a size limit;
 * - it receives nothing from the server but those props.
 */

import { isSafeHtml } from './safe-html';

/** Brand on components made by `sprout()` (a registered symbol, so separate copies of the package agree). */
export const SPROUT: unique symbol = Symbol.for('pledgestack.sprout') as never;

/** Custom element that wraps a sprout's server HTML. */
export const SPROUT_TAG = 'pledge-sprout';

export const SPROUT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** When a sprout becomes interactive. */
export type GrowStrategy = 'load' | 'visible' | 'idle' | 'interaction' | 'media';
export const GROW_STRATEGIES: readonly GrowStrategy[] = ['load', 'visible', 'idle', 'interaction', 'media'];
export const DEFAULT_GROW: GrowStrategy = 'visible';

/** Default limit on a sprout's serialized props. */
export const DEFAULT_MAX_PROPS_BYTES = 64 * 1024;

export interface SproutOptions {
  /** Render the sprout's HTML on the server too (default true). `false`: the browser renders it from scratch. */
  ssr?: boolean;
  /** Largest serialized props allowed, in bytes (default 64 KiB). */
  maxPropsBytes?: number;
  /** Runtime that renders and grows the sprout (default `'react'`). */
  runtime?: string;
}

/** What `sprout()` records on the component it returns. */
export interface SproutInfo {
  name: string;
  runtime: string;
  /** The runtime's component (a React component for the `react` runtime). */
  component: unknown;
  ssr: boolean;
  maxPropsBytes: number;
}

/** Props every sprout accepts besides its own. */
export interface SproutControlProps {
  /** When the sprout becomes interactive (default `'visible'`). */
  grow?: GrowStrategy;
  /** Media query for `grow="media"`. */
  growMedia?: string;
}

/** React's `createElement`, as far as sprouts without React need it. */
export type SproutCreateElement = (type: string, props: Record<string, unknown> | null) => unknown;

const CREATE_ELEMENT_KEY = Symbol.for('pledgestack.sproutCreateElement');

/**
 * Lets sprouts that don't import React (`vanillaSprout()`) render inside a
 * page that React renders. React's side of the framework (the React
 * renderer, `pledgestack/client`) registers `createElement` here; the
 * vanilla sprout module never loads React itself. Kept on `globalThis`
 * under a registered symbol so separately bundled copies agree.
 */
export function setSproutCreateElement(createElement: SproutCreateElement): void {
  (globalThis as unknown as Record<symbol, SproutCreateElement | undefined>)[CREATE_ELEMENT_KEY] = createElement;
}

/** The `createElement` registered with `setSproutCreateElement`, if any. */
export function getSproutCreateElement(): SproutCreateElement | undefined {
  return (globalThis as unknown as Record<symbol, SproutCreateElement | undefined>)[CREATE_ELEMENT_KEY];
}

export function validateSproutName(name: string): string {
  if (typeof name !== 'string' || !SPROUT_NAME_RE.test(name)) {
    throw new Error(`sprout(): invalid name ${JSON.stringify(name)} (letters, digits, "_" and "-", starting with a letter, at most 64)`);
  }
  return name;
}

/** Builds the info `sprout()` attaches; validates the options. */
export function makeSproutInfo(name: string, component: unknown, options: SproutOptions = {}): SproutInfo {
  validateSproutName(name);
  const maxPropsBytes = options.maxPropsBytes ?? DEFAULT_MAX_PROPS_BYTES;
  if (!Number.isInteger(maxPropsBytes) || maxPropsBytes <= 0) throw new Error(`sprout(${name}): maxPropsBytes must be a positive integer`);
  const runtime = options.runtime ?? 'react';
  if (!/^[a-z][a-z0-9-]*$/.test(runtime)) throw new Error(`sprout(${name}): invalid runtime ${JSON.stringify(runtime)}`);
  return { name, runtime, component, ssr: options.ssr ?? true, maxPropsBytes };
}

/**
 * The sprout info of a component, or `undefined`. Components made by the
 * older `island()` helper count as React sprouts, so they keep working in
 * html-rendered apps.
 */
export function sproutInfoOf(component: unknown): SproutInfo | undefined {
  if (typeof component !== 'function') return undefined;
  const info = (component as unknown as Record<symbol, SproutInfo | undefined>)[SPROUT];
  if (info) return info;
  const island = component as unknown as { islandName?: unknown; Component?: unknown };
  if (typeof island.islandName === 'string' && typeof island.Component === 'function') {
    return makeSproutInfo(island.islandName, island.Component);
  }
  return undefined;
}

/** Thrown when a sprout's props are not plain JSON data, or too large. */
export class SproutPropsError extends Error {
  constructor(sprout: string, path: string, problem: string) {
    super(`sprout ${sprout}: ${path} ${problem}. Sprout props are sent to the browser as JSON: pass plain data (strings, numbers, booleans, null, arrays, plain objects, Dates).`);
    this.name = 'SproutPropsError';
  }
}

const MAX_DEPTH = 64;

function describe(value: object): string {
  const name = (value as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' && name ? `a ${name}` : 'an object with a custom prototype';
}

function isSecretLike(value: object): boolean {
  // pledgestack-secret's Secret: matched by name so shared doesn't depend on it.
  return (value as { constructor?: { name?: unknown } }).constructor?.name === 'Secret' && typeof (value as { reveal?: unknown }).reveal === 'function';
}

/** Copies `value` as JSON data, throwing `SproutPropsError` (with the path) on anything else. */
function toJsonData(sprout: string, value: unknown, path: string, ancestors: Set<object>, depth: number): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new SproutPropsError(sprout, path, `is ${value}, which JSON cannot represent`);
    return value;
  }
  if (typeof value === 'undefined') return undefined;
  if (typeof value === 'function') throw new SproutPropsError(sprout, path, 'is a function (functions cannot run in the browser; handle the event inside the sprout)');
  if (typeof value === 'bigint') throw new SproutPropsError(sprout, path, 'is a bigint (pass it as a string)');
  if (typeof value === 'symbol') throw new SproutPropsError(sprout, path, 'is a symbol');
  if (depth > MAX_DEPTH) throw new SproutPropsError(sprout, path, `is nested more than ${MAX_DEPTH} levels deep`);
  const obj = value as object;
  if (isSecretLike(obj)) throw new SproutPropsError(sprout, path, 'is a Secret (secrets never go to the browser)');
  if (isSafeHtml(obj)) throw new SproutPropsError(sprout, path, 'is SafeHtml (pass the data and render it inside the sprout)');
  if (ancestors.has(obj)) throw new SproutPropsError(sprout, path, 'refers back to itself (a cycle)');
  if (obj instanceof Date) {
    if (Number.isNaN(obj.getTime())) throw new SproutPropsError(sprout, path, 'is an invalid Date');
    return obj.toISOString();
  }
  ancestors.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.map((item, i) => {
        const v = toJsonData(sprout, item, `${path}[${i}]`, ancestors, depth + 1);
        return v === undefined ? null : v;
      });
    }
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) throw new SproutPropsError(sprout, path, `is ${describe(obj)} (only plain objects are sent)`);
    if (Object.getOwnPropertySymbols(obj).length > 0) throw new SproutPropsError(sprout, path, 'has symbol keys');
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && (desc.get || desc.set)) throw new SproutPropsError(sprout, `${path}.${key}`, 'is a getter (pass the value instead)');
      const v = toJsonData(sprout, (obj as Record<string, unknown>)[key], `${path}.${key}`, ancestors, depth + 1);
      if (v !== undefined) out[key] = v;
    }
    return out;
  } finally {
    ancestors.delete(obj);
  }
}

/**
 * Checks a sprout's props and returns them as JSON. Throws
 * `SproutPropsError` naming the offending prop path, or when the JSON is
 * larger than `maxBytes`.
 */
export function serializeSproutProps(sprout: string, props: Record<string, unknown>, maxBytes = DEFAULT_MAX_PROPS_BYTES): string {
  const data = toJsonData(sprout, props, 'props', new Set(), 0) ?? {};
  const json = JSON.stringify(data);
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > maxBytes) {
    throw new SproutPropsError(sprout, 'props', `are ${bytes} bytes of JSON, over the ${maxBytes}-byte limit (send less data, page it, or raise maxPropsBytes in sprout() options)`);
  }
  return json;
}

/** Splits `grow`/`growMedia` from a sprout's own props and validates them. */
export function splitSproutProps(sprout: string, props: Record<string, unknown>): { own: Record<string, unknown>; grow: GrowStrategy; growMedia?: string } {
  const { grow = DEFAULT_GROW, growMedia, children, key: _key, ...own } = props as Record<string, unknown> & SproutControlProps & { children?: unknown; key?: unknown };
  void _key;
  if (!GROW_STRATEGIES.includes(grow as GrowStrategy)) {
    throw new Error(`sprout ${sprout}: grow=${JSON.stringify(grow)} is not one of ${GROW_STRATEGIES.join(', ')}`);
  }
  if (grow === 'media' && (typeof growMedia !== 'string' || growMedia.trim() === '')) {
    throw new Error(`sprout ${sprout}: grow="media" needs a growMedia media query`);
  }
  if (growMedia !== undefined && typeof growMedia !== 'string') throw new Error(`sprout ${sprout}: growMedia must be a string`);
  if (children !== undefined && children !== null) {
    throw new SproutPropsError(sprout, 'props.children', 'is set (server markup cannot be passed into a sprout; pass data and render it inside)');
  }
  return { own, grow: grow as GrowStrategy, growMedia: growMedia as string | undefined };
}
