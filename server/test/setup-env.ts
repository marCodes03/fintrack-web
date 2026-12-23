// Runs before any test file imports prisma.ts. Points Prisma at the local test database only.
import { assertLocalTestDb, DEFAULT_TEST_DB_URL } from './db-guard';

const url = process.env['TEST_DATABASE_URL'] || DEFAULT_TEST_DB_URL;
assertLocalTestDb(url);

process.env['DATABASE_URL'] = url;
process.env['DIRECT_URL'] = url;
process.env['JWT_SECRET'] = 'test-secret-not-for-production';
process.env['NODE_ENV'] = 'test';
