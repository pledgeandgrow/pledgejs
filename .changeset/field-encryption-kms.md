---
"@pledgestack/kit": minor
---

Field-level encryption (ROADMAP-2 goal 150): `.encrypted()` on text fields, `createRepository(db, schema, { keyring })` encrypts at rest with the key id stored next to the data, `staticFieldKeyring` and `kmsFieldKeyring` (envelope encryption). KMS adapters `awsKms`, `gcpKms` and `azureKeyVault` (goal 149) take the SDK client you already use.
