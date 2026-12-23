import { execSync } from 'node:child_process';
import { assertLocalTestDb, DEFAULT_TEST_DB_URL } from './db-guard';

export default function setup(): void {
  const url = process.env['TEST_DATABASE_URL'] || DEFAULT_TEST_DB_URL;
  assertLocalTestDb(url);
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
  });
}
