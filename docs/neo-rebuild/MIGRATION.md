# Migration strategy

Validated migrations:

- SQLite schema changes create a backup before migration.
- Corrupt databases are preserved and replaced with a clean integrity-checked database.
- Settings persistence stores only validated UX/memory flags and never writes secrets.
- Native, worker and package boundaries retain explicit compatibility fallbacks until their replacement passes.
- Old repository remotes and runtime aliases were removed only after source/package checks.

Legacy UX migration is implemented for the prior Neo-compatible data directory. It copies only validated boolean `alwaysOnTop`, `cursorBuddyEnabled`, and `autoClickEnabled` fields into `%APPDATA%\Neo`, accepts UTF-8 BOM JSON, writes an atomic target and versioned marker, and never copies providers or secrets. A real packaged run migrated the compatible source while preserving its SHA-256 hash and directory. Cleanup remains explicit and confirmation-gated.

Rollback remains preservation of the old directory/database plus migration backups; Neo never automatically deletes either.