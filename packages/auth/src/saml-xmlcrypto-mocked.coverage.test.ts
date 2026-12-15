import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SAMLConfig } from './saml';

/**
 * The optional deps are mocked with a tiny fake DOM so the verifier's
 * fail-closed coverage logic can be exercised without the real packages.
 * The fake "XML" is JSON: { id?, assertions: [{ id? }], signatures: n }.
 */
interface FakeEl {
  attrs: Record<string, string>;
  tag: string;
  getAttribute(name: string): string | null;
  getElementsByTagNameNS(ns: string, local: string): FakeEl[];
  toString(): string;
}

function el(tag: string, attrs: Record<string, string>, children: FakeEl[] = []): FakeEl {
  return {
    attrs,
    tag,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    getElementsByTagNameNS: (_ns, local) => children.filter((c) => c.tag === local),
    toString: () => `<${tag} ${JSON.stringify(attrs)}/>`,
  };
}

const state = vi.hoisted(() => ({
  refs: [] as Array<{ uri?: string }>,
  checkThrows: false,
  parseThrows: false,
  noRoot: false,
  loaded: [] as unknown[],
  certs: [] as string[],
}));

vi.mock('@node-saml/xml-crypto', () => ({
  SignedXml: class {
    constructor(opts: { publicCert: string }) {
      state.certs.push(opts.publicCert);
    }
    loadSignature(node: unknown) {
      state.loaded.push(node);
    }
    checkSignature(_xml: string) {
      if (state.checkThrows) throw new Error('invalid signature');
      return state.refs;
    }
  },
}));

vi.mock('@xmldom/xmldom', () => ({
  DOMParser: class {
    parseFromString(xml: string) {
      if (state.parseThrows) throw new Error('parse');
      if (state.noRoot) return { documentElement: null };
      const spec = JSON.parse(xml) as {
        rootAttrs?: Record<string, string>;
        assertions: Array<Record<string, string>>;
        signatures: number;
      };
      const children = [
        ...spec.assertions.map((a) => el('Assertion', a)),
        ...Array.from({ length: spec.signatures }, () => el('Signature', {})),
      ];
      return { documentElement: el('Response', spec.rootAttrs ?? {}, children) };
    }
  },
  XMLSerializer: class {
    serializeToString(node: FakeEl) {
      return `serialized:${node.getAttribute('ID') ?? node.getAttribute('Id') ?? node.getAttribute('id') ?? 'none'}`;
    }
  },
}));

const { createXmlCryptoVerifier } = await import('./saml-xmlcrypto');

const config = { idpCertificate: 'CERT-PEM' } as unknown as SAMLConfig;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

beforeEach(() => {
  state.refs = [];
  state.checkThrows = false;
  state.parseThrows = false;
  state.noRoot = false;
  state.loaded = [];
  state.certs = [];
});

describe('createXmlCryptoVerifier (mocked deps)', () => {
  it('returns the assertion when its ID is a validated reference', async () => {
    const verify = await createXmlCryptoVerifier();
    state.refs = [{ uri: '#a1' }];
    const out = verify(b64({ assertions: [{ ID: 'a1' }], signatures: 1 }), config);
    expect(out).toBe('serialized:a1');
    expect(state.certs).toEqual(['CERT-PEM']);
    expect(state.loaded).toHaveLength(1);
  });

  it('accepts an assertion signed via its enclosing Response', async () => {
    const verify = await createXmlCryptoVerifier();
    state.refs = [{ uri: '#resp' }];
    expect(verify(b64({ rootAttrs: { ID: 'resp' }, assertions: [{ Id: 'x' }], signatures: 1 }), config)).toBe(
      'serialized:x',
    );
  });

  it('rejects an assertion that is not covered by any reference (wrapping)', async () => {
    const verify = await createXmlCryptoVerifier();
    state.refs = [{ uri: '#other' }];
    expect(verify(b64({ rootAttrs: { ID: 'resp' }, assertions: [{ ID: 'evil' }], signatures: 1 }), config)).toBeNull();
  });

  it('selects the covered assertion, not an uncovered sibling', async () => {
    const verify = await createXmlCryptoVerifier();
    state.refs = [{ uri: '#good' }];
    expect(verify(b64({ assertions: [{ ID: 'evil' }, { id: 'good' }], signatures: 1 }), config)).toBe(
      'serialized:good',
    );
  });

  it('fails closed when the signature check throws', async () => {
    const verify = await createXmlCryptoVerifier();
    state.checkThrows = true;
    expect(verify(b64({ assertions: [{ ID: 'a1' }], signatures: 1 }), config)).toBeNull();
  });

  it('fails closed when there is no assertion or no signature', async () => {
    const verify = await createXmlCryptoVerifier();
    state.refs = [{ uri: '#a1' }];
    expect(verify(b64({ assertions: [], signatures: 1 }), config)).toBeNull();
    expect(verify(b64({ assertions: [{ ID: 'a1' }], signatures: 0 }), config)).toBeNull();
  });

  it('fails closed on parse errors or a missing document element', async () => {
    const verify = await createXmlCryptoVerifier();
    state.parseThrows = true;
    expect(verify(b64({ assertions: [{ ID: 'a1' }], signatures: 1 }), config)).toBeNull();
    state.parseThrows = false;
    state.noRoot = true;
    expect(verify(b64({ assertions: [{ ID: 'a1' }], signatures: 1 }), config)).toBeNull();
  });
});
