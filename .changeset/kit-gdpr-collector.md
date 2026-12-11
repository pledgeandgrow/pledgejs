---
"@pledgestack/kit": minor
---

GDPR operations on the kit data layer (ROADMAP goal 61): `defineSchema(..., { ownerColumn })` names the data subject's column and `schemaDataCollector(db, schema, { mode, canDelete, retentionReason })` is a `GDPRManager` (pledgestack-privacy) data source — export returns typed, JSON-safe rows; deletion deletes owned rows or, with `mode: 'anonymize'`, nulls the optional `.pii()` columns; legal holds are exported but kept.
