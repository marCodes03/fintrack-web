import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { assertLocalTestDb } from './db-guard';

describe('test database guard', () => {
  it('rejects a non-local host', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@db.example.supabase.co:5432/fintrack_test')).toThrow(/not localhost/);
  });
  it('rejects a database name without the _test suffix', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@localhost:5432/fintrack_db')).toThrow(/_test/);
  });
  it('rejects a URL whose host or hostaddr parameter points elsewhere', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@localhost:5433/x_test?host=db.example.supabase.co')).toThrow(/host/);
    expect(() => assertLocalTestDb('postgresql://u:p@localhost:5433/x_test?hostaddr=10.0.0.5')).toThrow(/host/);
  });
  it('rejects a path with more than one segment that ends in _test', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@localhost:5433/fintrack_db/x_test')).toThrow(/_test/);
  });
  it('accepts a local _test database', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@127.0.0.1:5432/fintrack_test')).not.toThrow();
  });
});

describe('migrate:local guard', () => {
  // The script refuses before it runs prisma, so these calls never touch a database.
  const refused = (url: string) =>
    spawnSync(process.execPath, ['scripts/migrate-local.mjs', 'guard_probe'], { env: { ...process.env, MIGRATIONS_SHADOW_URL: url }, encoding: 'utf8' });

  it.each([
    ['a path with more than one segment', 'postgresql://u:p@localhost:5433/fintrack_db/x_migrations', /_migrations/],
    ['a name not ending in _migrations', 'postgresql://u:p@localhost:5433/fintrack_test', /_migrations/],
    ['a host parameter', 'postgresql://u:p@localhost:5433/x_migrations?host=db.example.com', /host/],
    ['a remote host', 'postgresql://u:p@db.example.com:5433/x_migrations', /not local/],
  ])('refuses %s', (_label, url, message) => {
    const res = refused(url);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(message);
  });
});
