import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { trustedHtml, trustedScriptUrl, clearChildren, __resetTrustedTypesPolicyForTests, PLEDGE_TRUSTED_TYPES_POLICY } from './trusted-types';

/** A minimal Trusted Types factory: records policies, refuses duplicates like the CSP does. */
function installFakeTrustedTypes() {
  const created: string[] = [];
  class TrustedHTML {
    constructor(readonly value: string) {}
    toString() { return this.value; }
  }
  (globalThis as { trustedTypes?: unknown }).trustedTypes = {
    createPolicy(name: string, rules: { createHTML: (s: string) => string; createScriptURL: (s: string) => string }) {
      if (created.includes(name)) throw new TypeError(`Policy ${name} already exists`);
      created.push(name);
      return {
        createHTML: (s: string) => new TrustedHTML(rules.createHTML(s)),
        createScriptURL: (s: string) => rules.createScriptURL(s),
      };
    },
  };
  return { created, TrustedHTML };
}

describe('ROADMAP goal 38: the framework Trusted Types policy', () => {
  beforeEach(() => __resetTrustedTypesPolicyForTests());
  afterEach(() => {
    delete (globalThis as { trustedTypes?: unknown }).trustedTypes;
    delete (globalThis as { location?: unknown }).location;
    __resetTrustedTypesPolicyForTests();
  });

  it('creates exactly one policy named "pledge" and mints TrustedHTML through it', () => {
    const { created, TrustedHTML } = installFakeTrustedTypes();
    const a = trustedHtml('<p>x</p>');
    trustedHtml('<p>y</p>');
    expect(created).toEqual([PLEDGE_TRUSTED_TYPES_POLICY]);
    expect(a).toBeInstanceOf(TrustedHTML);
  });

  it('refuses cross-origin script URLs', () => {
    installFakeTrustedTypes();
    (globalThis as { location?: unknown }).location = { href: 'https://app.example/', origin: 'https://app.example' };
    expect(trustedScriptUrl('/__pledge__/client.js')).toBe('https://app.example/__pledge__/client.js');
    expect(() => trustedScriptUrl('https://cdn.attacker.example/x.js')).toThrow(/cross-origin/);
  });

  it('degrades to plain strings where Trusted Types are unsupported', () => {
    expect(trustedHtml('<b>x</b>')).toBe('<b>x</b>');
  });

  it('clearChildren empties an element without an HTML sink', () => {
    const doc = new JSDOM('<div id="r"><p>a</p><p>b</p></div>').window.document;
    const el = doc.getElementById('r')!;
    clearChildren(el);
    expect(el.childNodes.length).toBe(0);
  });

  it('no client source assigns innerHTML/outerHTML or calls DOMParser without the policy', () => {
    const dir = __dirname;
    const offenders: string[] = [];
    for (const f of readdirSync(dir)) {
      if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f) || f === 'trusted-types.ts') continue;
      const lines = readFileSync(join(dir, f), 'utf-8').split(/\r?\n/);
      lines.forEach((line, i) => {
        if (/^\s*(\*|\/\/)/.test(line)) return;
        if (/\.(innerHTML|outerHTML)\s*=(?!=)/.test(line) && !/trustedHtml\(/.test(line)) offenders.push(`${f}:${i + 1}`);
        if (/insertAdjacentHTML|document\.write\(/.test(line)) offenders.push(`${f}:${i + 1}`);
        if (/parseFromString\(/.test(line) && !/trustedHtml\(/.test(line)) offenders.push(`${f}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
