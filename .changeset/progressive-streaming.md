---
"pledgestack-shared": minor
"pledgestack-renderer-react": patch
"pledgestack-core": patch
---

Streamed pages (routes with `loading.tsx`) are progressive again: the shell is sent as soon as it is ready and each slow Suspense section streams in when it resolves. Before, the React renderer waited for the whole page and then dropped the last boundaries, so slow sections never appeared. React's streamed inline scripts carry the CSP nonce.
