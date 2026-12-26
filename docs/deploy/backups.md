# Backups and the restore drill (ROADMAP-2 goal 187)

A backup you have not restored is a hope. The restore drill takes a backup
of a live database, loses the database, restores it and smoke-tests the
result — every week in CI (`.github/workflows/restore-drill.yml`), and on
demand:

```sh
pnpm build:packages && node scripts/restore-drill.mjs
```

The drill runs on SQLite (no service needed). Postgres follows the same
steps with the commands below.

## Procedure

1. **Back up online and consistently.**
   - SQLite: `VACUUM INTO '/backups/app-2026-12-12.sqlite'` (or
     `sqlite3 app.sqlite ".backup /backups/app.sqlite"`) while the app runs.
     Never copy the database file of a running app.
   - Postgres: `pg_dump --format=custom --no-owner --file=app.dump "$DATABASE_URL"`.
2. **Encrypt before the backup leaves the host.** The drill uses
   AES-256-GCM with a 256-bit key from `PLEDGE_BACKUP_KEY` (64 hex
   characters, kept in your secret manager, never next to the backups); `age`
   or your storage provider's customer-managed keys work too. Authenticated
   encryption means a tampered backup is refused rather than restored.
3. **Record a checksum** (`sha256sum app.dump.enc > app.dump.enc.sha256`) and
   store both off-site, with retention (for example 7 daily, 4 weekly,
   12 monthly) and object lock / immutability so a compromised server cannot
   delete them.
4. **Restore** into a new, empty database: verify the checksum, decrypt,
   then `pg_restore --clean --if-exists --no-owner --dbname "$RESTORE_URL" app.dump`
   or copy the SQLite file into place.
5. **Smoke-test the restore** before you point traffic at it:
   - integrity: `PRAGMA integrity_check` / `PRAGMA foreign_key_check`, or for
     Postgres `pg_amcheck` and a `SELECT count(*)` per table;
   - the `pledge_migrations` table matches your migration files and
     `runMigrations` is a no-op;
   - row counts and a sample of rows match the source at the backup point;
   - the audit log's hash chain verifies (`pledge audit verify-log <file>`
     for file sinks, `verify()` of `sqlAuditLog(db)` for the database);
   - the app serves it: `/health`, `/ready` and a page that reads data.

## What the drill checks

`scripts/restore-drill.mjs` seeds a database through migrations, backs it up
with `VACUUM INTO` while it stays writable, encrypts and checksums the backup,
deletes the database, refuses a tampered copy, restores, then runs: integrity
and foreign-key checks, the migrations table against the migration files, a
no-op migration re-run, row-for-row equality with the source, the absence of
writes made after the backup point, the audit hash chain, and an HTTP smoke
test through the framework's Node server (`/health`, `/ready`, a route that
reads the restored data). It exits non-zero at the first failed step.

Quarterly, also run the drill on a copy of a real backup in a staging
environment and record the time it took (your real recovery time).
