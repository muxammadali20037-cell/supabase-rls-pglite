# Changelog

## 0.1.0

First release.

- `createTestDb()` applies `supabase/migrations` to PGlite with Supabase roles, `auth.*`, storage and default privileges recreated
- `asUser()`, `asAnon()`, `asServiceRole()`, `asRole()` run queries with the right role and JWT claims
- `createUser()` inserts into `auth.users` so `on_auth_user_created` triggers run
- `clone()`, `tablesWithoutRls()`, `expectDenied()`, `isRlsError()`
- Automatic loading of PGlite contrib extensions; hosted-only extensions are skipped and reported
- `supabase-rls-pglite` CLI: fails CI when a table has no Row Level Security
