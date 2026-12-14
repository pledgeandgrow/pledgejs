---
"pledgestack-core": patch
---

A page that throws while `pledge build` prerenders it now fails the build with its URL, its file and the first app stack frame (`Prerendering "/boom" failed in app/boom/page.tsx: …`) instead of only the bare error message.
