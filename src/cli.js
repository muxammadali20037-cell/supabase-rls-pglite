#!/usr/bin/env node
// Apply supabase/migrations to an in-memory Postgres and report tables that
// are exposed to the API without Row Level Security.
import { parseArgs } from 'node:util';
import { relative } from 'node:path';
import { createTestDb } from './index.js';

const HELP = `Usage: supabase-rls-pglite [options]

Applies your Supabase migrations to an in-memory Postgres (PGlite) and lists
tables that do not have Row Level Security enabled. Exits with code 1 if any
are found, so it can run in CI.

Options:
  -m, --migrations <dir>   Migrations folder (default: supabase/migrations)
  -s, --schemas <list>     Comma-separated schemas to check (default: public)
      --seed <file>        Also apply a seed file, e.g. supabase/seed.sql
      --ignore <list>      Comma-separated tables to ignore, e.g. public.countries
      --no-fail            Report problems but always exit with code 0
  -h, --help               Show this help
`;

let args;
try {
  args = parseArgs({
    options: {
      migrations: { type: 'string', short: 'm', default: 'supabase/migrations' },
      schemas: { type: 'string', short: 's', default: 'public' },
      seed: { type: 'string' },
      ignore: { type: 'string', default: '' },
      'no-fail': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }).values;
} catch (err) {
  console.error(err.message + '\n\n' + HELP);
  process.exit(2);
}

if (args.help) {
  console.log(HELP);
  process.exit(0);
}

const list = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const schemas = list(args.schemas);
const ignore = new Set(list(args.ignore));

let db;
const started = Date.now();
try {
  db = await createTestDb({ migrations: args.migrations, seed: args.seed ?? false });
} catch (err) {
  console.error(`✖ ${err.message}`);
  process.exit(2);
}

console.log(`✔ Applied ${db.appliedFiles.length} file(s) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
for (const { name, file } of db.skippedExtensions) {
  console.log(`  ⚠ skipped extension "${name}" (first seen in ${file}): not available in PGlite`);
}

const missing = (await db.tablesWithoutRls({ schemas })).filter(
  (t) => !ignore.has(`${t.schema}.${t.table}`) && !ignore.has(t.table),
);
await db.close();

if (missing.length === 0) {
  console.log(`✔ Every table in ${schemas.join(', ')} has Row Level Security enabled`);
  process.exit(0);
}

console.log(`✖ ${missing.length} table(s) without Row Level Security:`);
for (const t of missing) console.log(`  - ${t.schema}.${t.table}`);
console.log(`\nFix: alter table <name> enable row level security;  (then add policies)`);
console.log(`Checked: ${relative(process.cwd(), args.migrations) || '.'}`);
process.exit(args['no-fail'] ? 0 : 1);
