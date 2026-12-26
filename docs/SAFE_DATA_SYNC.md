# Safe production-to-development data sync

Install `bsdtar` (libarchive tools) and run `bun run convex:sync-prod-to-dev --yes` only when a development
deployment needs representative data. The script exports production into a
temporary directory, validates the exported table and field names, removes
authentication, agent, test-mode and file-storage data, replaces personal and
incident content with synthetic placeholders, imports the sanitized archive,
and deletes the temporary workspace on every exit path.

The script deliberately rejects `--include-file-storage`. Stored files can
contain evidence or other personal content and require a separate reviewed
sanitization process.

The script uses Convex's ZIP export format, unpacks only recognized document
entries, and creates a fresh ZIP for the import. README files, file storage,
unknown files, and component metadata are not copied. Global `_tables` metadata
is filtered to included tables, and each copied table receives a valid modern
`"uniform"` generated schema. The sharded-counter component is supported with
synthetic counter names.

The sanitized copy preserves Convex document IDs and required relational
references so that the development data remains internally consistent. It
removes external identifiers and optional user links wherever possible. User
records are renamed to `[DEV USER n]`, driver records to `[DEV DRIVER n]`, and
required report and review text is replaced with synthetic text. Existing
production authentication and agent tokens are never imported.

The sanitizer fails closed when it sees a table or field that is not explicitly
listed in `scripts/sanitize-convex-export.ts`. Update that allowlist and add a
fixture test before making any schema change that should be copied. Do not
replace this workflow with a raw Convex export or retain a production archive
under `EXPORT_DIR`.

The copy is pseudonymized. Internal document IDs, dates, competition history and relationships may still identify people when combined with other records.
Use Convex's managed backups for disaster recovery and apply the same access
controls to the destination deployment.
