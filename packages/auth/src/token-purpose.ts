/**
 * Purpose binding for HMAC-signed tokens.
 *
 * Sessions, OAuth state and email-verification tokens share one wire format
 * (`base64url(JSON).HMAC`) and, through `defineAuth`, one secret. Without a
 * purpose in the MAC, a token minted for one use verifies as any other: an
 * anonymous user could copy the OAuth `state` from a login redirect and send
 * it back as a session cookie. Every MAC therefore covers a domain-separation
 * label as well as the payload, so a token only verifies for the purpose it
 * was signed for.
 */
export type TokenPurpose = 'session' | 'email-verification' | 'oauth-state' | 'oauth-state-param';

/** The bytes a token's HMAC covers: the purpose label, a NUL, then the payload. */
export function purposeBound(purpose: TokenPurpose, encoded: string): string {
  return `pledge:${purpose}:v1\u0000${encoded}`;
}
