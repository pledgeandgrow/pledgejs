---
"@pledgestack/kit": minor
---

Typed API routes: `apiRoute()` declares a route's body, query and output with kit schemas (validated, 422/400 on bad input), `createApiClient<typeof api>(apiManifest(api))` gives a typed client, and `openApiDocument()` generates an OpenAPI 3.1 document from the same definitions. Search params now carry metadata for OpenAPI.
