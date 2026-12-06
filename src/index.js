import { PGlite } from '@electric-sql/pglite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { SUPABASE_STUBS } from './stubs.js';
import { rewriteExtensions, loadContrib } from './extensions.js';

export { SUPABASE_STUBS } from './stubs.js';

const RLS_ERROR = /row-level security|permission denied/i;

/** True if the error came from Row Level Security or a missing privilege. */
export function isRlsError(err) {
  return Boolean(err && RLS_ERROR.test(String(err.message ?? err)));
}

/**
 * Resolve when `promiseOrFn` is rejected by RLS or a missing privilege, and
 * return the error. Throws if it succeeds or fails for another reason.
 */
export async function expectDenied(promiseOrFn) {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (err) {
    if (isRlsError(err)) return err;
    throw err;
  }
  const e = new Error('Expected the query to be denied by Row Level Security, but it succeeded.');
  e.code = 'ERR_ASSERTION';
  throw e;
}

function lineOf(sql, position) {
  const pos = Number(position);
  if (!Number.isFinite(pos) || pos <= 0) return undefined;
  return sql.slice(0, pos).split('\n').length;
}

function listSqlFiles(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(path, f));
}

function toList(v) {
  if (v === undefined || v === null || v === false) return [];
  return Array.isArray(v) ? v : [v];
}

function readMigrations({ cwd, migrations, seed, transform, providedNames }) {
  const migrationDir = resolve(cwd, migrations);
  const files = listSqlFiles(migrationDir);
  const seedFiles = toList(seed === true ? 'supabase/seed.sql' : seed)
    .flatMap((s) => listSqlFiles(resolve(cwd, s)));

  const load = new Set();
  const skipped = new Map();
  const prepared = [...files, ...seedFiles].map((file) => {
    let sql = readFileSync(file, 'utf8');
    if (transform) sql = transform(sql, file) ?? sql;
    const r = rewriteExtensions(sql, providedNames);
    r.load.forEach((n) => load.add(n));
    r.skipped.forEach((n) => skipped.set(n, basename(file)));
    return { file, sql: r.sql };
  });

  return { migrationDir, files, prepared, load: [...load], skipped };
}

function userClaims(user, extra) {
  const id = typeof user === 'string' ? user : user?.id;
  if (!id) throw new TypeError('asUser() needs a user object with an id, or a user id string.');
  const u = typeof user === 'object' ? user : {};
  return {
    sub: id,
    role: 'authenticated',
    aud: 'authenticated',
    ...(u.email ? { email: u.email } : {}),
    ...(u.phone ? { phone: u.phone } : {}),
    app_metadata: u.appMetadata ?? { provider: 'email', providers: ['email'] },
    user_metadata: u.userMetadata ?? {},
    is_anonymous: Boolean(u.isAnonymous),
    ...extra,
  };
}

function wrap(runner) {
  const api = {
    /** Run a query and return its rows. */
    async query(sql, params = []) {
      return (await runner.query(sql, params)).rows;
    },
    /** First row, or undefined. */
    async one(sql, params = []) {
      return (await api.query(sql, params))[0];
    },
    /** First column of the first row, or undefined. */
    async val(sql, params = []) {
      const row = await api.one(sql, params);
      return row ? Object.values(row)[0] : undefined;
    },
    /** Number of rows inserted, updated or deleted. */
    async run(sql, params = []) {
      const r = await runner.query(sql, params);
      return r.affectedRows ?? 0;
    },
    /** Run one or more statements without parameters. */
    async exec(sql) {
      await runner.exec(sql);
    },
  };
  return api;
}

function makeTestDb(pg, state) {
  const base = wrap(pg);

  async function as(role, claims, fn, opts = {}) {
    return pg.transaction(async (tx) => {
      await tx.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', $2, true),
                set_config('request.jwt.claim.role', $3, true),
                set_config('request.jwt.claim.email', $4, true)`,
        [JSON.stringify(claims), claims.sub ?? '', role, claims.email ?? ''],
      );
      await tx.query(`set local role "${String(role).replace(/"/g, '""')}"`);
      const result = await fn(wrap(tx));
      if (opts.rollback) await tx.rollback();
      return result;
    });
  }

  const db = {
    /** The underlying PGlite instance. */
    pg,
    /** Extensions that were skipped because PGlite does not have them: [{ name, file }]. */
    skippedExtensions: [...state.skipped].map(([name, file]) => ({ name, file })),
    /** Migration files that were applied, in order. */
    appliedFiles: state.appliedFiles,

    ...base,

    /**
     * Insert a row into auth.users (triggers on auth.users run, as in Supabase)
     * and return a user object for asUser().
     */
    async createUser(input = {}) {
      const row = await base.one(
        `insert into auth.users (id, email, phone, raw_user_meta_data, raw_app_meta_data, is_anonymous, email_confirmed_at)
         values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4::jsonb, $5::jsonb, $6, now())
         returning id, email, phone, raw_user_meta_data, raw_app_meta_data, is_anonymous`,
        [
          input.id ?? null,
          input.email ?? null,
          input.phone ?? null,
          JSON.stringify(input.userMetadata ?? {}),
          JSON.stringify(input.appMetadata ?? { provider: 'email', providers: ['email'] }),
          Boolean(input.isAnonymous),
        ],
      );
      return {
        id: row.id,
        email: row.email ?? undefined,
        phone: row.phone ?? undefined,
        userMetadata: row.raw_user_meta_data,
        appMetadata: row.raw_app_meta_data,
        isAnonymous: row.is_anonymous,
      };
    },

    /** Run `fn` as a signed-in user (role `authenticated`, auth.uid() = user.id). */
    asUser(user, fn, opts = {}) {
      return as('authenticated', userClaims(user, opts.claims), fn, opts);
    },

    /** Run `fn` as a signed-out visitor (role `anon`). */
    asAnon(fn, opts = {}) {
      return as('anon', { role: 'anon', ...opts.claims }, fn, opts);
    },

    /** Run `fn` with the service role key (bypasses RLS). */
    asServiceRole(fn, opts = {}) {
      return as('service_role', { role: 'service_role', ...opts.claims }, fn, opts);
    },

    /** Run `fn` as any database role with any JWT claims. */
    asRole(role, claims, fn, opts = {}) {
      return as(role, { role, ...claims }, fn, opts);
    },

    /** Tables in the given schemas that do not have Row Level Security enabled. */
    async tablesWithoutRls({ schemas = ['public'] } = {}) {
      return base.query(
        `select n.nspname as schema, c.relname as table
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p') and not c.relrowsecurity and n.nspname = any($1)
          order by 1, 2`,
        [schemas],
      );
    },

    /** A new, independent database with the same contents as this one right now. */
    async clone() {
      const dump = await pg.dumpDataDir('none');
      const copy = new PGlite({ loadDataDir: dump, extensions: state.extensions });
      await copy.waitReady;
      return makeTestDb(copy, state);
    },

    /** Shut the database down. */
    close() {
      return pg.close();
    },
  };
  return db;
}

/**
 * Create an in-memory Postgres with Supabase's roles, auth/storage schemas and
 * default privileges, then apply your migrations to it.
 */
export async function createTestDb(options = {}) {
  const {
    cwd = process.cwd(),
    migrations = 'supabase/migrations',
    seed = false,
    extensions: userExtensions = {},
    transform,
    pgliteOptions = {},
  } = options;

  const providedNames = new Set(
    Object.keys(userExtensions).flatMap((k) => [k.toLowerCase(), k.toLowerCase().replace(/_/g, '-')]),
  );
  const { migrationDir, files, prepared, load, skipped } = readMigrations({
    cwd,
    migrations,
    seed,
    transform,
    providedNames,
  });

  if (files.length === 0 && options.allowEmpty !== true) {
    throw new Error(
      `No .sql migrations found in ${migrationDir}. Pass { migrations: 'path/to/migrations' } ` +
        `or { allowEmpty: true } to start from an empty database.`,
    );
  }

  const extensions = { ...(await loadContrib(load)), ...userExtensions };
  const pg = new PGlite({ ...pgliteOptions, extensions });
  await pg.waitReady;
  await pg.exec(SUPABASE_STUBS);

  const appliedFiles = [];
  for (const { file, sql } of prepared) {
    try {
      await pg.exec(sql);
    } catch (err) {
      const line = lineOf(sql, err.position);
      const where = line ? `${file}:${line}` : file;
      const e = new Error(`Migration failed at ${where}\n${err.message}`, { cause: err });
      e.file = file;
      e.line = line;
      await pg.close().catch(() => {});
      throw e;
    }
    appliedFiles.push(file);
  }

  return makeTestDb(pg, { extensions, skipped, appliedFiles });
}

export default createTestDb;
