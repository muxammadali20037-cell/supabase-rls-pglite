import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createTestDb } from '../src/index.js';
import { rewriteExtensions } from '../src/extensions.js';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const basic = join(here, 'fixtures', 'basic');
const broken = join(here, 'fixtures', 'broken');
const cli = join(here, '..', 'src', 'cli.js');

test('a failing migration reports the file and line', async () => {
  await assert.rejects(createTestDb({ cwd: broken }), (err) => {
    assert.match(err.message, /20260102000000_bad\.sql:3/);
    assert.equal(err.line, 3);
    return true;
  });
});

test('missing migrations folder gives a clear error', async () => {
  await assert.rejects(createTestDb({ cwd: here, migrations: 'nope' }), /No \.sql migrations found/);
});

test('allowEmpty starts from an empty Supabase-like database', async () => {
  const db = await createTestDb({ cwd: here, migrations: 'nope', allowEmpty: true });
  try {
    const roles = await db.query(`select rolname from pg_roles where rolname in ('anon','authenticated','service_role') order by 1`);
    assert.deepEqual(roles.map((r) => r.rolname), ['anon', 'authenticated', 'service_role']);
  } finally {
    await db.close();
  }
});

test('seed files are applied after migrations', async () => {
  const db = await createTestDb({ cwd: basic, seed: true });
  try {
    assert.equal(await db.val('select note from audit_log'), 'seeded');
  } finally {
    await db.close();
  }
});

test('transform can rewrite SQL before it runs', async () => {
  const db = await createTestDb({
    cwd: basic,
    transform: (sql, file) => (file.endsWith('_todos.sql') ? sql.replace('audit_log', 'audit_entries') : sql),
  });
  try {
    assert.deepEqual(await db.tablesWithoutRls(), [{ schema: 'public', table: 'audit_entries' }]);
  } finally {
    await db.close();
  }
});

test('rewriteExtensions keeps supported, skips unsupported', () => {
  const r = rewriteExtensions(
    `create extension if not exists "pgcrypto" with schema extensions;
     create extension pg_cron;
     comment on extension pg_cron is 'Job scheduler for PostgreSQL';
     create extension if not exists plpgsql;`,
  );
  assert.deepEqual(r.load, ['pgcrypto']);
  assert.deepEqual(r.skipped, ['pg_cron']);
  assert.match(r.sql, /create extension if not exists "pgcrypto"/);
  assert.doesNotMatch(r.sql, /^\s*create extension pg_cron/m);
  assert.doesNotMatch(r.sql, /^\s*comment on extension pg_cron/m);
  assert.match(r.sql, /create extension if not exists plpgsql/);
});

test('CLI exits 1 and names tables without RLS', async () => {
  await assert.rejects(run('node', [cli], { cwd: basic }), (err) => {
    assert.equal(err.code, 1);
    assert.match(err.stdout, /public\.audit_log/);
    assert.match(err.stdout, /skipped extension "pg_graphql"/);
    return true;
  });
});

test('CLI exits 0 when the table is ignored', async () => {
  const { stdout } = await run('node', [cli, '--ignore', 'public.audit_log'], { cwd: basic });
  assert.match(stdout, /Every table in public has Row Level Security enabled/);
});

test('CLI exits 2 when a migration fails', async () => {
  await assert.rejects(run('node', [cli], { cwd: broken }), (err) => {
    assert.equal(err.code, 2);
    assert.match(err.stderr, /_bad\.sql:3/);
    return true;
  });
});
