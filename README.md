# supabase-rls-pglite

Test your Supabase **Row Level Security** policies against your **real migrations** — in-process, in seconds. No Docker, no `supabase start`, no running Postgres.

```sh
npx supabase-rls-pglite
```

```
✔ Applied 3 file(s) in 2.3s
  ⚠ skipped extension "pg_graphql" (first seen in 20260101000000_profiles.sql): not available in PGlite
  ⚠ skipped extension "pg_net" (first seen in 20260101000000_profiles.sql): not available in PGlite
✖ 1 table(s) without Row Level Security:
  - public.audit_log
```

Tested on production projects with 22 and 101 migrations: they apply in about 3 and 5 seconds.

It reads `supabase/migrations` exactly as the Supabase CLI writes it, applies it to [PGlite](https://github.com/electric-sql/pglite) (real Postgres compiled to WebAssembly) with Supabase's roles, `auth.*` functions, storage schema and default privileges recreated, and lets you run queries **as a specific user**.

## Why

A missing or wrong RLS policy is the most common way Supabase apps leak data. Testing policies usually means Docker, the Supabase CLI and a local stack that takes a while to boot — so most projects never do it. This package makes an RLS test as cheap as a unit test:

- **Zero config** — point it at your existing migrations folder. No new file format, no pgTAP.
- **Fast** — a fresh database with your schema in a few seconds; `clone()` copies it in about half a second.
- **CI-friendly** — plain Node, no services. Works with `node:test`, Vitest, Jest.
- **Honest about gaps** — extensions only hosted Supabase has (`pg_graphql`, `pg_net`, `pg_cron`, `pgsodium`, …) are skipped and reported, not silently faked.

## Install

```sh
npm install --save-dev supabase-rls-pglite
```

Node 20 or newer.

## Check that every table has RLS

```sh
npx supabase-rls-pglite                      # checks schema "public"
npx supabase-rls-pglite --schemas public,api
npx supabase-rls-pglite --ignore public.countries
npx supabase-rls-pglite --migrations db/migrations --seed supabase/seed.sql
```

Exit codes: `0` all good, `1` tables without RLS found, `2` a migration failed (the file and line are printed). Add `--no-fail` to report without failing.

## Write RLS tests

```js
// test/todos.rls.test.js — run with: node --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, expectDenied } from 'supabase-rls-pglite';

let db, alice, bob;

before(async () => {
  db = await createTestDb();                       // applies supabase/migrations
  alice = await db.createUser({ email: 'alice@example.com' });
  bob = await db.createUser({ email: 'bob@example.com' });
  await db.asUser(alice, (tx) => tx.exec(`insert into todos (task) values ('alice only')`));
});

after(() => db.close());

test('users only see their own todos', async () => {
  const rows = await db.asUser(bob, (tx) => tx.query('select * from todos'));
  assert.equal(rows.length, 0);
});

test("users cannot edit other people's todos", async () => {
  const changed = await db.asUser(bob, (tx) => tx.run(`update todos set task = 'hacked'`));
  assert.equal(changed, 0);
});

test('users cannot insert rows for someone else', async () => {
  await expectDenied(
    db.asUser(bob, (tx) => tx.query('insert into todos (user_id, task) values ($1, $2)', [alice.id, 'spoof'])),
  );
});

test('signed-out visitors see nothing', async () => {
  assert.equal(await db.asAnon((tx) => tx.val('select count(*)::int from todos')), 0);
});
```

> RLS on `select`, `update` and `delete` **filters rows silently** — it does not throw. Assert on row counts (`tx.run()` returns the number of affected rows). Only `insert`/`update` rows that fail a `with check` clause, and missing privileges, raise errors — that is what `expectDenied()` catches.

## API

### `createTestDb(options?) → Promise<TestDb>`

| Option | Default | |
| --- | --- | --- |
| `cwd` | `process.cwd()` | Folder other paths are resolved from |
| `migrations` | `'supabase/migrations'` | Folder (files run in name order) or a single `.sql` file |
| `seed` | `false` | `true` for `supabase/seed.sql`, or a path / array of paths |
| `extensions` | `{}` | Extra PGlite extensions, e.g. `{ vector }` |
| `transform` | — | `(sql, file) => sql` to patch a file before it runs |
| `allowEmpty` | `false` | Start from an empty Supabase-like database if no migrations exist |
| `pgliteOptions` | `{}` | Passed to `new PGlite()` |

Contrib extensions PGlite ships (`uuid-ossp`, `pgcrypto`, `citext`, `pg_trgm`, `btree_gist`, `hstore`, `ltree`, `unaccent`, …) are detected from your `create extension` statements and loaded automatically.

### `TestDb`

| Method | |
| --- | --- |
| `createUser({ id?, email?, phone?, userMetadata?, appMetadata?, isAnonymous? })` | Inserts into `auth.users` — your `on_auth_user_created` triggers run — and returns a user |
| `asUser(user, fn, { claims?, rollback? })` | Runs `fn(tx)` in a transaction as role `authenticated` with `auth.uid() = user.id` |
| `asAnon(fn, opts?)` | Same, as role `anon` |
| `asServiceRole(fn, opts?)` | Same, as `service_role` (bypasses RLS) |
| `asRole(role, claims, fn, opts?)` | Any role, any JWT claims |
| `query` / `one` / `val` / `run` / `exec` | Run SQL as the `postgres` superuser (for setup) |
| `tablesWithoutRls({ schemas? })` | `[{ schema, table }]` for tables with RLS disabled |
| `clone()` | Independent copy of the current state — handy for `beforeEach` |
| `skippedExtensions`, `appliedFiles` | What happened during setup |
| `pg` | The underlying PGlite instance |
| `close()` | Shut down |

`tx` inside `asUser`/`asAnon`/… has the same `query` / `one` / `val` / `run` / `exec` methods. If `fn` throws, the transaction is rolled back. Pass `{ rollback: true }` to always roll back.

Custom claims are merged into the JWT and visible through `auth.jwt()`:

```js
await db.asUser(bob, (tx) => tx.query('select * from todos'), {
  claims: { app_metadata: { role: 'admin' } },
});
```

### `expectDenied(promiseOrFn) → Promise<Error>`

Resolves with the error if it was a row-level-security or `permission denied` error; throws if the query succeeded or failed for another reason.

### `isRlsError(err) → boolean`

## What is recreated

- Roles `anon`, `authenticated`, `service_role` (with `BYPASSRLS`), `authenticator`, and the `supabase_*` admin roles migrations sometimes reference
- `auth.users`, `auth.identities`, `auth.uid()`, `auth.role()`, `auth.email()`, `auth.jwt()` — reading `request.jwt.claims` the same way PostgREST sets it
- `storage.buckets`, `storage.objects` (RLS on), `storage.foldername()`, `storage.filename()`, `storage.extension()`
- The `supabase_realtime` publication, so `alter publication supabase_realtime add table …` works
- Supabase's default privileges: new tables, sequences and functions in `public` are granted to `anon`, `authenticated` and `service_role` — so, like production, RLS is the only thing protecting them

## Limitations

- This is an emulation of the database layer, not Supabase. There is no GoTrue, PostgREST or Storage API; you test policies with SQL.
- Extensions PGlite does not ship are skipped. If your migrations *call* them (e.g. `cron.schedule(...)`), use `transform` to remove those lines. pgvector is not bundled; pass your own via `extensions`.
- PGlite runs a recent Postgres version, which may differ from your project's.
- Only one connection — perfect for tests, not for concurrency testing.

## How it compares

- **pgTAP + `supabase test db`** — the official way. Runs on the real Supabase stack, but needs Docker and tests are written in SQL.
- **[`supabase-test`](https://www.npmjs.com/package/supabase-test)** — a full TypeScript testing framework with per-test transactions; needs a running Postgres / Supabase local stack.
- **[`pglite-test`](https://www.npmjs.com/package/pglite-test)** — PGlite-based, built around the pgpm module system.
- **supabase-rls-pglite** — smallest possible setup for projects that already use the Supabase CLI: reads `supabase/migrations` as-is, needs nothing running, and includes a one-command RLS check for CI.

## CI

```yaml
# .github/workflows/rls.yml
name: RLS
on: [push, pull_request]
jobs:
  rls:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx --yes supabase-rls-pglite
```

## Contributing

Issues and pull requests are welcome — especially migrations from real projects that fail to apply. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
