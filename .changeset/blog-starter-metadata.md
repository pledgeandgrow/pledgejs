---
"create-pledge-app": patch
---

Blog starter: `generateMetadata` takes the route params directly, so each pre-rendered post gets its own title and description instead of failing back to the static metadata.
