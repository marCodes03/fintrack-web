// Shared guard: tests may only ever touch a local database whose name ends in _test.
export function assertLocalTestDb(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Refusing to run tests: TEST_DATABASE_URL is not a valid URL.');
  }
  const host = parsed.hostname;
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`Refusing to run tests: database host "${host}" is not localhost or 127.0.0.1.`);
  }
  // A `host` or `hostaddr` query parameter makes the pg driver connect somewhere else than the URL's host.
  if (parsed.searchParams.has('host') || parsed.searchParams.has('hostaddr')) {
    throw new Error('Refusing to run tests: the database URL has a host or hostaddr parameter.');
  }
  if (!/^\w+_test$/.test(dbName)) {
    throw new Error(`Refusing to run tests: database name "${dbName}" does not end in _test.`);
  }
}

export const DEFAULT_TEST_DB_URL = 'postgresql://fintrack:fintrack_secret_password@localhost:3332/fintrack_test';
