---
'pledgestack': minor
---

Images in static exports. `output: 'export'` sites published pages whose `<Image>` sources pointed at the server-only `/_pledge/image` endpoint, so every image 404ed on a static host. `pledge build` now renders the variants the pages reference into `__pledge__/img/` (with sharp, when installed) and rewrites the pages. The image endpoint also honours `f=`, the format parameter `<Image>` sends: AVIF/WebP sources were served as the original bytes.
