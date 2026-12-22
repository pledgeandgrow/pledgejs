---
"pledgestack": minor
---

`pledge start` answers pages about six times faster and API routes about five times faster, with every protection still on.

- **`pledge start --profile`** records where the server spends its time and writes a flame graph to `.pledge-profile/start.html`. Add `--seconds 30` to stop on its own. Node.js does not allow its profiler inside the file sandbox, so that one layer is off while recording: use it on a test server.
- Pages no longer search for an optional React package on every request, and paths that are not files in `public/` no longer go through the link check. A path that was not a file is remembered for one second, so a file added to `public/` while the server runs can take that long to appear.
- Short answers now carry a `Content-Length`.
