import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createTestDb, expectDenied, isRlsError } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const basic = join(here, 'fixtures', 'basic');

let db;
let alice;
let bob;

before(async () => {
  db = await createTestDb({ cwd: basic });
  alice = await db.createUser({ email: 'alice@example.com', userMetadata: { username: 'alice' } });
  bob = await db.createUser({ email: 'bob@example.com', userMetadata: { username: 'bob' } });
  await db.asUser(alice, (tx) =>
    tx.exec(`insert into todos (task) values ('alice private');
             insert into todos (task, is_public) values ('alice public', true);`),
  );
  await db.asUser(bob, (tx) => tx.exec(`insert into todos (task) values ('bob private')`));
});

after(() => db?.close());

test('applies migrations and skips extensions PGlite does not have', () => {
  assert.equal(db.appliedFiles.length, 3);
  assert.deepEqual(db.skippedExtensions.map((e) => e.name).sort(), ['pg_graphql', 'pg_net']);
});

test('auth helpers resolve the signed-in user', async () => {
  const row = await db.asUser(alice, (tx) => tx.one('select auth.uid() as uid, auth.role() as role, auth.email() as email'));
  assert.deepEqual(row, { uid: alice.id, role: 'authenticated', email: 'alice@example.com' });
});

test('triggers on auth.users run when a user is created', async () => {
  const name = await db.val('select username from profiles where id = $1', [alice.id]);
  assert.equal(name, 'alice');
});

test('a user sees own rows and public rows only', async () => {
  const tasks = await db.asUser(alice, (tx) => tx.query('select task from todos order by id'));
  assert.deepEqual(tasks.map((t) => t.task), ['alice private', 'alice public']);

  const bobTasks = await db.asUser(bob, (tx) => tx.query('select task from todos order by id'));
  assert.deepEqual(bobTasks.map((t) => t.task), ['alice public', 'bob private']);
});

test("a user cannot change someone else's rows", async () => {
  const changed = await db.asUser(bob, (tx) => tx.run(`update todos set task = 'hacked' where task = 'alice private'`));
  assert.equal(changed, 0);
  const deleted = await db.asUser(bob, (tx) => tx.run(`delete from todos where task like 'alice%'`));
  assert.equal(deleted, 0);
});

test('inserting a row owned by someone else is denied', async () => {
  const err = await expectDenied(
    db.asUser(bob, (tx) => tx.query('insert into todos (user_id, task) values ($1, $2)', [alice.id, 'spoof'])),
  );
  assert.match(err.message, /row-level security/);
});

test('anon sees public rows only and cannot insert', async () => {
  const tasks = await db.asAnon((tx) => tx.query('select task from todos'));
  assert.deepEqual(tasks.map((t) => t.task), ['alice public']);
  await expectDenied(db.asAnon((tx) => tx.query(`insert into todos (user_id, task) values ($1, 'x')`, [alice.id])));
});

test('service role bypasses RLS', async () => {
  const n = await db.asServiceRole((tx) => tx.val('select count(*)::int from todos'));
  assert.equal(n, 3);
});

test('custom JWT claims reach auth.jwt()', async () => {
  const admin = await db.createUser({ email: 'admin@example.com', appMetadata: { role: 'admin' } });
  const n = await db.asUser(admin, (tx) => tx.val('select count(*)::int from todos'));
  assert.equal(n, 3);

  const viaClaims = await db.asUser(bob, (tx) => tx.val('select count(*)::int from todos'), {
    claims: { app_metadata: { role: 'admin' } },
  });
  assert.equal(viaClaims, 3);
});

test('storage policies work with storage.foldername()', async () => {
  await db.asUser(alice, (tx) =>
    tx.query(`insert into storage.objects (bucket_id, name, owner) values ('avatars', $1, $2)`, [`${alice.id}/me.png`, alice.id]),
  );
  await expectDenied(
    db.asUser(alice, (tx) =>
      tx.query(`insert into storage.objects (bucket_id, name, owner) values ('avatars', $1, $2)`, [`${bob.id}/x.png`, alice.id]),
    ),
  );
});

test('rollback option leaves no trace', async () => {
  await db.asUser(alice, (tx) => tx.exec(`insert into todos (task) values ('temporary')`), { rollback: true });
  const n = await db.val(`select count(*)::int from todos where task = 'temporary'`);
  assert.equal(n, 0);
});

test('errors inside asUser roll back the transaction', async () => {
  await assert.rejects(
    db.asUser(alice, async (tx) => {
      await tx.exec(`insert into todos (task) values ('half done')`);
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await db.val(`select count(*)::int from todos where task = 'half done'`), 0);
  assert.equal(await db.val('select current_user'), 'postgres');
});

test('clone() gives an independent copy', async () => {
  const copy = await db.clone();
  try {
    await copy.exec('delete from todos');
    assert.equal(await copy.val('select count(*)::int from todos'), 0);
    assert.equal(await db.val('select count(*)::int from todos'), 3);
    const n = await copy.asUser(alice, (tx) => tx.val('select count(*)::int from profiles'));
    assert.ok(n >= 2);
  } finally {
    await copy.close();
  }
});

test('tablesWithoutRls() finds tables that forgot RLS', async () => {
  assert.deepEqual(await db.tablesWithoutRls(), [{ schema: 'public', table: 'audit_log' }]);
});

test('expectDenied() fails when the query succeeds', async () => {
  await assert.rejects(expectDenied(db.asServiceRole((tx) => tx.query('select 1'))), /but it succeeded/);
});

test('isRlsError() recognises RLS and privilege errors', () => {
  assert.equal(isRlsError(new Error('new row violates row-level security policy for table "x"')), true);
  assert.equal(isRlsError(new Error('permission denied for table users')), true);
  assert.equal(isRlsError(new Error('syntax error')), false);
});
