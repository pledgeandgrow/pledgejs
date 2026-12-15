import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { createXmlCryptoVerifier } from './saml-xmlcrypto';

let installed = true;
try {
  const req = createRequire(import.meta.url);
  req.resolve('@node-saml/xml-crypto');
  req.resolve('@xmldom/xmldom');
} catch {
  installed = false;
}

describe('createXmlCryptoVerifier without optional deps', () => {
  it.skipIf(installed)('fails closed with an install hint when deps are missing', async () => {
    await expect(createXmlCryptoVerifier()).rejects.toThrow(
      /requires optional dependencies.*npm install @node-saml\/xml-crypto @xmldom\/xmldom/s,
    );
  });
});
