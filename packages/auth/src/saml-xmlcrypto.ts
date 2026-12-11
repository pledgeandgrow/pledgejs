import type { SAMLConfig } from './saml';

/**
 * SECURITY-100 goal 22 — maintained XML-DSig integration for SAML.
 *
 * `createXmlCryptoVerifier()` wires `@node-saml/xml-crypto` (the audited
 * dsig implementation behind `@node-saml/passport-saml`) into
 * `SAMLConfig.signatureVerifier`. Both packages are OPTIONAL dependencies —
 * they are dynamically imported only here, never declared in package.json
 * (mirrors the repo's optional-integration pattern), and a missing install
 * fails with a clear `npm install` hint.
 *
 * The returned verifier is fail-closed end to end:
 *   - `checkSignature` must validate the referenced content;
 *   - the `<Assertion>` must be covered by a validated reference — either
 *     directly (`#assertion-id`) or via its enclosing signed `<Response>`,
 *     which makes the assertion signed-by-envelope. An assertion merely
 *     *adjacent* to a signature is rejected (wrapping attack surface);
 *   - `null` means reject — there is no fallback to the built-in C14N
 *     subset verifier (the delegation contract in `saml.ts`).
 *
 * ```ts
 * const config = {
 *   ...samlConfig,
 *   signatureVerifier: await createXmlCryptoVerifier(),
 * };
 * ```
 */

interface XmlDomDocument {
  documentElement: XmlDomElement;
  toString(): string;
}
interface XmlDomElement {
  getAttribute(name: string): string | null;
  getElementsByTagNameNS(ns: string, local: string): ArrayLike<XmlDomElement>;
  toString(): string;
}
interface SignedXmlInstance {
  loadSignature(node: XmlDomElement): void;
  checkSignature(xml: string): Array<{ uri?: string }>;
}

export async function createXmlCryptoVerifier(): Promise<NonNullable<SAMLConfig['signatureVerifier']>> {
  let SignedXml: new (opts: { publicCert: string }) => SignedXmlInstance;
  let DOMParser: new () => { parseFromString(xml: string, mime: string): XmlDomDocument };
  let XMLSerializer: new () => { serializeToString(node: XmlDomElement): string };
  try {
    ({ SignedXml } = await import('@node-saml/xml-crypto') as never as {
      SignedXml: typeof SignedXml;
    });
    ({ DOMParser, XMLSerializer } = await import('@xmldom/xmldom') as never as {
      DOMParser: typeof DOMParser;
      XMLSerializer: typeof XMLSerializer;
    });
  } catch {
    throw new Error(
      'SAML XML-DSig verifier requires optional dependencies — run ' +
        '`npm install @node-saml/xml-crypto @xmldom/xmldom` to enable ' +
        'the maintained signature path (goal 22).',
    );
  }

  return (samlResponse: string, config: SAMLConfig): string | null => {
    let xml: string;
    try {
      xml = Buffer.from(samlResponse, 'base64').toString('utf8');
    } catch {
      return null;
    }

    let doc: XmlDomDocument;
    try {
      doc = new DOMParser().parseFromString(xml, 'text/xml');
    } catch {
      return null;
    }
    const root = doc.documentElement;
    if (!root) return null;

    const assertions = root.getElementsByTagNameNS('*', 'Assertion');
    const signatures = root.getElementsByTagNameNS('*', 'Signature');
    if (assertions.length === 0 || signatures.length === 0) return null;

    let refs: Array<{ uri?: string }>;
    try {
      const sig = new SignedXml({ publicCert: config.idpCertificate });
      sig.loadSignature(signatures[0]!);
      refs = sig.checkSignature(xml);
    } catch {
      return null;
    }

    const covered = new Set(refs.map((r) => (r.uri ?? '').replace(/^#/, '')));
    const idOf = (el: XmlDomElement): string | null =>
      el.getAttribute('ID') ?? el.getAttribute('Id') ?? el.getAttribute('id');
    const responseSigned = covered.has(idOf(root) ?? '');

    const serializer = new XMLSerializer();
    for (const assertion of Array.from(assertions)) {
      const id = idOf(assertion);
      if (covered.has(id ?? '') || responseSigned) {
        return serializer.serializeToString(assertion);
      }
    }
    return null;
  };
}
