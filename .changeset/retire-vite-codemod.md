---
"pledgestack": minor
---

`pledge codemod retire-vite` moves a project off `bundler: 'vite'` (supported until 2027-06-30): it removes the setting from `pledge.config.*`, imports of the Vite adapter and its package.json entry. The `pledge dev` notice points to it and to `docs/guides/retire-vite.md`.
