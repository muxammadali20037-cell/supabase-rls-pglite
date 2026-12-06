// Detects `create extension` statements in migrations. Extensions that PGlite
// ships as contrib modules are loaded automatically; extensions that only exist
// on hosted Supabase (pg_graphql, pg_net, pgsodium, ...) are skipped so the rest
// of the migration can still run.

/** Postgres extension name -> PGlite contrib module name */
export const PGLITE_CONTRIB = {
  'uuid-ossp': 'uuid_ossp',
  amcheck: 'amcheck',
  bloom: 'bloom',
  btree_gin: 'btree_gin',
  btree_gist: 'btree_gist',
  citext: 'citext',
  cube: 'cube',
  dict_int: 'dict_int',
  dict_xsyn: 'dict_xsyn',
  earthdistance: 'earthdistance',
  file_fdw: 'file_fdw',
  fuzzystrmatch: 'fuzzystrmatch',
  hstore: 'hstore',
  intarray: 'intarray',
  isn: 'isn',
  lo: 'lo',
  ltree: 'ltree',
  moddatetime: 'moddatetime',
  pageinspect: 'pageinspect',
  pg_buffercache: 'pg_buffercache',
  pg_freespacemap: 'pg_freespacemap',
  pg_surgery: 'pg_surgery',
  pg_trgm: 'pg_trgm',
  pg_visibility: 'pg_visibility',
  pg_walinspect: 'pg_walinspect',
  pgcrypto: 'pgcrypto',
  seg: 'seg',
  tablefunc: 'tablefunc',
  tcn: 'tcn',
  tsm_system_rows: 'tsm_system_rows',
  tsm_system_time: 'tsm_system_time',
  unaccent: 'unaccent',
};

/** Extensions another extension needs when created with CASCADE. */
const REQUIRES = { earthdistance: ['cube'] };

/** Always available, nothing to load. */
const BUILTIN = new Set(['plpgsql']);

const CREATE_EXT = /\bcreate\s+extension\s+(?:if\s+not\s+exists\s+)?("?)([A-Za-z0-9_-]+)\1[^;]*;/gi;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
}

/**
 * Scan one migration file.
 * @param {string} sql
 * @param {Set<string>} provided extension names the caller already supplies
 * @returns {{ sql: string, load: string[], skipped: string[] }}
 */
export function rewriteExtensions(sql, provided = new Set()) {
  const load = new Set();
  const skipped = new Set();

  let out = sql.replace(CREATE_EXT, (stmt, _q, rawName) => {
    const name = rawName.toLowerCase();
    if (BUILTIN.has(name) || provided.has(name)) return stmt;
    if (PGLITE_CONTRIB[name]) {
      load.add(name);
      for (const dep of REQUIRES[name] ?? []) load.add(dep);
      return stmt;
    }
    skipped.add(name);
    return `-- [supabase-rls-pglite] skipped, not available in PGlite: ${stmt.replace(/\s+/g, ' ')}`;
  });

  for (const name of skipped) {
    const other = new RegExp(
      `\\b(?:comment\\s+on|alter|drop)\\s+extension\\s+(?:if\\s+exists\\s+)?("?)${escapeRe(name)}\\1[^;]*;`,
      'gi',
    );
    out = out.replace(other, (stmt) => `-- [supabase-rls-pglite] skipped: ${stmt.replace(/\s+/g, ' ')}`);
  }

  return { sql: out, load: [...load], skipped: [...skipped] };
}

/**
 * Import the PGlite contrib modules for the given extension names.
 * @param {string[]} names
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadContrib(names) {
  const extensions = {};
  for (const name of names) {
    const mod = PGLITE_CONTRIB[name];
    if (!mod) continue;
    const m = await import(`@electric-sql/pglite/contrib/${mod}`);
    extensions[mod] = m[mod];
  }
  return extensions;
}
