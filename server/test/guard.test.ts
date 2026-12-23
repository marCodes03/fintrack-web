import { describe, it, expect } from 'vitest';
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
  it('accepts a local _test database', () => {
    expect(() => assertLocalTestDb('postgresql://u:p@127.0.0.1:5432/fintrack_test')).not.toThrow();
  });
});
