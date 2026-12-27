---
"pledgestack": minor
"pledgestack-server": patch
"pledgestack-shared": patch
"pledgestack-auth": minor
"pledgestack-api": patch
"pledgestack-privacy": patch
---

Security fixes from the 2026-12-17 bug audit:

- Sessions: `regenerateSessionAsync` (and `regenerateSession`) always mint a fresh `jti`, so the revoked pre-login token can't come back. Encrypted sessions and `EncryptionManager` refuse GCM tags shorter than 128 bits.
- Step-up: `markStepUp` records only the method(s) of the authentication that just happened; it now also accepts an array.
- Passwords: `verifyPassword` refuses a corrupt stored hash (non-hex or shorter than 16 bytes) instead of accepting any password.
- TOTP: `TotpReplayGuard.verify` serializes its check per secret, so one code can't pass twice concurrently.
- Uploads: the stored file extension follows the verified MIME type, not the client's file name (`x.html` sent as `image/png` is stored as `.png`); active-content extensions are refused for unchecked types.
- CSP nonce: script attributes are tokenized like a browser does, so a `src=` inside another attribute can't borrow the nonce; `/__pledge__/` srcs with `..`, `.`, `%`, `\` or empty segments, and repeated `src`, are never stamped.
- Static files from `public/` get the same default security headers (CSP, X-Frame-Options, nosniff, isolation) as other responses.
- WebSocket upgrades compare `Origin` with the site's origin (`siteUrl` or the bind address), never with the `Host` header.
- Server actions match the media type exactly: `text/plain;a=application/json` is refused with 415.
- DSAR: `submit` no longer waits for the code to be sent (its timing revealed which identifiers exist), and `verify`/`download` are serialized per request.
- `pledge start --reload`: every worker verifies its release again, including replacements forked after a crash.
- An IPv6 bind host (`::`) now gives a valid origin (`http://[::]:3000`).
