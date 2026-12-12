---
"@pledgestack/kit": minor
---

Safe migrations (ROADMAP-2 goal 185): `runMigrations` refuses destructive statements (DROP COLUMN, DROP TABLE, RENAME, column type changes, TRUNCATE) unless an earlier migration, applied in an earlier deploy, announced the drop with `-- pledge:deprecate table.column` (expand/contract); `-- pledge:unsafe <reason>` accepts one explicitly and `safety: 'off'` skips the check. On Postgres each migration runs under `SET LOCAL lock_timeout` (`lockTimeoutMs`, default 5000). `checkMigrationSafety()` and `destructiveStatements()` are exported for CI checks.
