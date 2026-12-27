// Usage: npm run migrate:local -- <name>
// Writes prisma/migrations/<yyyymmddhhmmss>_<name>/migration.sql from the diff between the existing
// migrations and schema.prisma, using a LOCAL shadow database. Never touches any other database.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = process.argv[2];
if (!name || !/^[a-z0-9_]+$/.test(name)) {
  console.error('Usage: npm run migrate:local -- <name>   (lowercase letters, digits, underscores)');
  process.exit(1);
}

const shadowUrl =
  process.env.MIGRATIONS_SHADOW_URL ||
  'postgresql://fintrack:fintrack_secret_password@localhost:5433/fintrack_migrations';
const shadow = new URL(shadowUrl);
const host = shadow.hostname;
if (host !== 'localhost' && host !== '127.0.0.1') {
  console.error(`Refusing to run: shadow database host "${host}" is not local.`);
  process.exit(1);
}
// A `host` or `hostaddr` parameter makes the driver connect somewhere else than the URL's host.
if (shadow.searchParams.has('host') || shadow.searchParams.has('hostaddr')) {
  console.error('Refusing to run: the shadow database URL has a host or hostaddr parameter.');
  process.exit(1);
}
// Prisma resets the shadow database, so only a database made for this may be used.
const shadowName = decodeURIComponent(shadow.pathname.replace(/^\//, ''));
if (!/^\w+_migrations$/.test(shadowName)) {
  console.error(`Refusing to run: shadow database "${shadowName}" does not end in _migrations.`);
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sql = execFileSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['prisma', 'migrate', 'diff',
    '--from-migrations', 'prisma/migrations',
    '--to-schema-datamodel', 'prisma/schema.prisma',
    '--shadow-database-url', shadowUrl,
    '--script'],
  { cwd: root, encoding: 'utf8', shell: process.platform === 'win32', env: { ...process.env, DATABASE_URL: shadowUrl, DIRECT_URL: shadowUrl } },
);

const d = new Date();
const p = (n) => String(n).padStart(2, '0');
const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
const dir = join(root, 'prisma', 'migrations', `${stamp}_${name}`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'migration.sql'), sql, 'utf8');
console.log(`Wrote ${dir}/migration.sql. Read it before committing.`);
