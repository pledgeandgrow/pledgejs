---
"pledgestack-renderer-react": patch
"pledgestack-core": patch
"pledgestack-image": patch
"pledgestack-server": patch
---

Security: require `react-server-dom-webpack` >= 19.2.9 (fixes an unauthenticated remote code execution in React Server Components). The optional peer range of `pledgestack-renderer-react` is now `^19.2.9`, so apps can no longer resolve a vulnerable version through it. Development dependencies move to React 19.2.9 and sharp 0.35.5+ (librsvg advisory); the workspace now resolves a single React version.
