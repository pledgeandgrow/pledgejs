---
"@pledgestack/kit": minor
---

Resumable uploads: `createResumableUploads()` (server) and `uploadFile()` (browser) upload in chunks with progress and continue from the server's offset after an interruption; the complete file is still sniffed and size-checked by `createUploader()`. `<DropZone>` and `useUpload()` in `@pledgestack/kit/react`.
