---
"create-pledge-app": minor
---

Tailwind classes win over the templates' own element styles. The reset (`*{margin:0;padding:0}`) and the link defaults were outside any CSS layer, which beats every Tailwind class: `p-4` or a text color on a link did nothing. They are now in `@layer base` in `app/globals.css`, and plain form buttons follow the theme.
