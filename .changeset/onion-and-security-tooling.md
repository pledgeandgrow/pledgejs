---
"pledgestack": minor
"pledgestack-server": minor
"pledgestack-shared": minor
"@pledgestack/kit": minor
---

Onion services and tools for security testers.

- **Onion mode** (`onion: { address, listen }`, docs/onion.md):
  - **Listener:** a listener for Tor only, on 127.0.0.1 or a unix socket, with its own `http://….onion` origin for CSRF and same-origin checks. The app is onion-only when `siteUrl` is the onion address.
  - **Rate limits:** kept per Tor circuit, read from the PROXY line that `HiddenServiceExportCircuitID haproxy` sends, instead of per IP (every onion visitor arrives from 127.0.0.1). Connections without that line are closed.
  - **Headers and CSP:** no `Date`, request-id or framework headers on onion responses, and a CSP that keeps only the app's own origin and onion hosts.
  - **Cookies:** the action token is `Secure` on onion requests.
  - **`pledge onion torrc`:** forwarding, circuit IDs, introduction rate limits and Tor's proof-of-work defense.
  - **`pledge onion check`:** run by `pledge build` when `onion` is set; fails when a page loads anything from a clearnet host.
- **`pledge qualify --no-js`** checks that every page of a running app works with JavaScript off.
- **`pledge probe`** runs dynamic checks against a running app, aimed at the routes and pages from the access inventory: sign-in, CSRF, open redirects, path traversal and exposed files, header injection, reflected markup, SSRF (canary listener), error details, headers and cookie flags. Use `--sarif` for code scanning. A target that is not on this machine needs `--remote`.
- **`pledge report --sarif <file>`** writes the findings as SARIF 2.1.0, and **`pledge report access --openapi <file>`** writes the attack surface as OpenAPI 3.1 for Burp, ZAP or Postman.
- **Tripwires** (`tripwires`):
  - decoy paths and a decoy form field (`actionForm().decoy`), recorded and answered like any unknown page or a successful post;
  - optional `block`;
  - `onTrip`, with kit's `tripwireAuditHook` for the hash-chained audit log.
- **`publishAttestation: true`** serves the build's attestation and the hashes of the files browsers download under `/.well-known/`. **`pledge report verify --url <site>`** checks a live site from outside against them.
