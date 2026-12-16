---
"pledgestack": minor
"create-pledge-app": minor
---

`render: 'html'`: pages and layouts render with PledgeStack's own renderer (`pledgestack/html`), with no React on the server and no JavaScript in the page. Interactive parts are **sprouts** (`*.sprout.tsx`, `sprout()` from `pledgestack/client`): server-rendered, they grow into React components in the browser on `grow="load" | "visible" | "idle" | "interaction" | "media"`. Sprout props are checked JSON (functions, class instances, cycles and `Secret` values are refused; 64 KiB limit). The renderer escapes text and attributes, refuses inline handlers and invalid names, blocks `javascript:` URLs and accepts unescaped markup only as `SafeHtml`. New `pledgestack/ui` kit: zero-JavaScript accessible components (Button, Input, Select, Table, Pagination, Nav, Card, Alert…) and `ui.css`. The blog starter uses `render: 'html'`. Design: docs/design/html-renderer-and-sprouts.md.
