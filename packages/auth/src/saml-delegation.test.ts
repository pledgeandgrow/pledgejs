import { describe, it, expect, vi } from 'vitest';
import { verifySAMLSignature, type SAMLConfig } from './saml';

const baseConfig: SAMLConfig = {
  entityId: 'https://sp.example',
  acsUrl: 'https://sp.example/acs',
  privateKey: 'k',
  certificate: 'c',
  idpEntityId: 'https://idp.example',
  idpSsoUrl: 'https://idp.example/sso',
  idpCertificate: 'cert',
};

const RESPONSE = Buffer.from('<Response/>').toString('base64');

describe('SAMLConfig.signatureVerifier delegation', () => {
  it('delegates the verdict to the external verifier', () => {
    const verifier = vi.fn().mockReturnValue('<Assertion><NameID>a@b.c</NameID></Assertion>');
    const ok = verifySAMLSignature(RESPONSE, { ...baseConfig, signatureVerifier: verifier });
    expect(ok).toBe(true);
    expect(verifier).toHaveBeenCalledWith(RESPONSE, expect.objectContaining({ entityId: baseConfig.entityId }));
  });

  it('null/false from the external verifier rejects (fail-closed, no built-in fallback)', () => {
    expect(
      verifySAMLSignature(RESPONSE, { ...baseConfig, signatureVerifier: () => null }),
    ).toBe(false);
    expect(
      verifySAMLSignature(RESPONSE, { ...baseConfig, signatureVerifier: () => false }),
    ).toBe(false);
    expect(
      verifySAMLSignature(RESPONSE, { ...baseConfig, signatureVerifier: () => '' }),
    ).toBe(false);
  });
});
