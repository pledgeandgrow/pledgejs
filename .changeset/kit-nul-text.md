---
"@pledgestack/kit": patch
---

Text fields refuse NUL characters (SQLite drivers truncated the stored value and Postgres rejects it). Found by the new tenant-isolation property test (ROADMAP-2 goal 140).
