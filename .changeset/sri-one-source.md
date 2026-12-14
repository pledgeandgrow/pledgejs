---
"pledgestack-server": minor
---

SRI and CSP from one source (ROADMAP-2 goal 107): with a CONTRACT-V3 build, `computeAssetIntegrity` returns pledgepack's manifest integrity instead of hashing `rsc-client.js` / `client.js` / `client.css`; the React Server Components path's `rsc-client.js` tag is replaced by the page's own entries; pledgejs's generated client assets (and their fingerprinted copies) are no longer served or fingerprinted; and pledgejs's `client.css` link is dropped from production pages (a page's CSS is what it imports). Dev is unchanged.
