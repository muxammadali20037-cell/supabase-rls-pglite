import type { PGlite, PGliteOptions, Extensions } from '@electric-sql/pglite';

export interface TestDbOptions {
  /** Folder the paths below are resolved from. Default: process.cwd() */
  cwd?: string;
  /** Migrations folder or a single .sql file. Default: 'supabase/migrations' */
  migrations?: string;
  /** Seed file(s) to apply after migrations. `true` means 'supabase/seed.sql'. Default: false */
  seed?: boolean | string | string[];
  /** Extra PGlite extensions, e.g. `{ vector }`. Detected contrib extensions are loaded automatically. */
  extensions?: Extensions;
  /** Rewrite each file's SQL before it runs. Return the new SQL. */
  transform?: (sql: string, file: string) => string | void;
  /** Start from an empty Supabase-like database when no migrations are found. */
  allowEmpty?: boolean;
  /** Passed through to `new PGlite()`. */
  pgliteOptions?: Omit<PGliteOptions, 'extensions'>;
}

export interface Queryable {
  /** Run a query and return its rows. */
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** First row, or undefined. */
  one<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** First column of the first row, or undefined. */
  val<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  /** Number of rows inserted, updated or deleted. */
  run(sql: string, params?: unknown[]): Promise<number>;
  /** Run one or more statements without parameters. */
  exec(sql: string): Promise<void>;
}

export interface TestUser {
  id: string;
  email?: string;
  phone?: string;
  userMetadata?: Record<string, unknown>;
  appMetadata?: Record<string, unknown>;
  isAnonymous?: boolean;
}

export interface CreateUserInput {
  id?: string;
  email?: string;
  phone?: string;
  userMetadata?: Record<string, unknown>;
  appMetadata?: Record<string, unknown>;
  isAnonymous?: boolean;
}

export interface AsOptions {
  /** Extra or overriding JWT claims, visible through auth.jwt(). */
  claims?: Record<string, unknown>;
  /** Roll the transaction back after `fn` returns. Default: false (commit). */
  rollback?: boolean;
}

export interface TestDb extends Queryable {
  /** The underlying PGlite instance (connected as the `postgres` superuser). */
  readonly pg: PGlite;
  /** Extensions that were skipped because PGlite does not have them. */
  readonly skippedExtensions: { name: string; file: string }[];
  /** Migration and seed files that were applied, in order. */
  readonly appliedFiles: string[];

  /** Insert into auth.users (triggers run) and return a user for asUser(). */
  createUser(input?: CreateUserInput): Promise<TestUser>;
  /** Run `fn` as a signed-in user: role `authenticated`, auth.uid() = user.id. */
  asUser<R>(user: TestUser | string, fn: (tx: Queryable) => Promise<R> | R, opts?: AsOptions): Promise<R>;
  /** Run `fn` as a signed-out visitor: role `anon`. */
  asAnon<R>(fn: (tx: Queryable) => Promise<R> | R, opts?: AsOptions): Promise<R>;
  /** Run `fn` with the service role, which bypasses RLS. */
  asServiceRole<R>(fn: (tx: Queryable) => Promise<R> | R, opts?: AsOptions): Promise<R>;
  /** Run `fn` as any database role with any JWT claims. */
  asRole<R>(role: string, claims: Record<string, unknown>, fn: (tx: Queryable) => Promise<R> | R, opts?: Omit<AsOptions, 'claims'>): Promise<R>;
  /** Tables in the given schemas without Row Level Security. Default schemas: ['public'] */
  tablesWithoutRls(opts?: { schemas?: string[] }): Promise<{ schema: string; table: string }[]>;
  /** A new, independent database with the same contents as this one right now. */
  clone(): Promise<TestDb>;
  /** Shut the database down. */
  close(): Promise<void>;
}

/** Create an in-memory Supabase-like Postgres and apply your migrations to it. */
export function createTestDb(options?: TestDbOptions): Promise<TestDb>;
export default createTestDb;

/** Resolves with the error if the query is denied by RLS or a missing privilege; throws otherwise. */
export function expectDenied(promiseOrFn: Promise<unknown> | (() => Promise<unknown>)): Promise<Error>;

/** True if the error came from Row Level Security or a missing privilege. */
export function isRlsError(err: unknown): boolean;

/** The SQL that recreates Supabase's roles, auth/storage schemas and default privileges. */
export const SUPABASE_STUBS: string;
