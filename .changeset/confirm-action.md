---
"@pledgestack/kit": minor
---

Destructive actions resist clickjacking: `action({ confirm: 'delete acme' })` requires the typed phrase in `_confirm` (428 otherwise) and refuses submissions from framed documents (`Sec-Fetch-Dest: iframe|frame|embed|object`, 403). `<ConfirmAction>` (`pledgestack-kit/react`) renders the phrase field, stays disabled when framed, and arms its button only 500 ms after the phrase matches. Without JS the form still posts and the server checks it.
