// Ambient declarations for optional Redis drivers. Neither package is a
// declared dependency — `session-factory` only imports them when the caller
// opts into `store: 'redis'` (mirrors packages/core/src/declarations.d.ts).
declare module 'redis' {
  export function createClient(options?: { url?: string }): {
    connect(): Promise<void>;
    get(key: string): Promise<string | null>;
    set(...args: unknown[]): Promise<unknown>;
    del(key: string): Promise<unknown>;
  };
  const redis: { createClient: typeof createClient };
  export default redis;
}

declare module 'ioredis' {
  export default class Redis {
    constructor(url?: string);
    get(key: string): Promise<string | null>;
    set(...args: unknown[]): Promise<unknown>;
    del(key: string): Promise<unknown>;
  }
}

// Optional SAML XML-DSig integration (goal 22) — imported only by
// `createXmlCryptoVerifier` when the operator opts in.
declare module '@node-saml/xml-crypto' {
  export class SignedXml {
    constructor(options?: { publicCert?: string; privateKey?: string });
    loadSignature(node: unknown): void;
    checkSignature(xml: string): Array<{ uri?: string }>;
  }
}

declare module '@xmldom/xmldom' {
  export class DOMParser {
    parseFromString(xml: string, mimeType: string): Document;
  }
  export class XMLSerializer {
    serializeToString(node: unknown): string;
  }
}
