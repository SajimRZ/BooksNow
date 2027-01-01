# Copilot instructions

## Database and Supabase changes

- Treat `supabase/migrations/` as the versioned source of truth for database schema changes. When a task changes tables, columns, constraints, indexes, functions, permissions, or persisted document shape, add a new ordered SQL migration; do not rely on an undocumented manual database edit.
- Keep database access code, schema/types, and focused tests consistent with the migration. Update the relevant setup or feature documentation, including `docs/FEATURE_STATUS.md` when a listed requirement changes.
- A committed migration is not the same as an applied migration. If the migration cannot be applied through an authorized database workflow, clearly tell the user which migration must be applied in the Supabase SQL Editor before the change will work. Do not claim the shared database was updated unless it was actually applied.
- Preserve existing access boundaries: use the server-only Supabase client for privileged operations, keep secrets out of client code and source control, and review row-level security and grants when changing access.
- Never reset, truncate, or otherwise overwrite shared Supabase data as part of routine development. Ask before any destructive database operation.
