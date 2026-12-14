---
"pledgestack-shared": patch
---

`DEFAULT_CONFIG.rootDir` is read when the config resolves instead of when the module loads. The client bundle imports the shared barrel, and `process.cwd()` at load time stopped every page from hydrating in the browser ("process is not defined").
