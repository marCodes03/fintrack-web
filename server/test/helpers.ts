import { prisma } from '../src/prisma';
import { signToken } from '../src/utils/jwt';
import { AUTH_COOKIE } from '../src/utils/authCookie';

/** Header that state-changing requests with a cookie must send (CSRF guard). */
export const CSRF_HEADERS = { 'X-Requested-With': 'fintrack', 'X-FinTrack-Client': '2' };

/** Empties every table except Prisma's migration history. Test database only (setup-env guards the URL). */
export async function resetDb(): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const list = rows.map(r => `"${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

let counter = 0;

export async function makeUser(overrides: { name?: string; email?: string } = {}): Promise<{ id: string; cookie: string }> {
  counter += 1;
  const user = await prisma.user.create({
    data: {
      email: overrides.email ?? `user${counter}-${Date.now()}@example.com`,
      name: overrides.name ?? `Test User ${counter}`,
      password: 'not-a-real-hash',
      emailVerified: true,
    },
  });
  return { id: user.id, cookie: `${AUTH_COOKIE}=${signToken(user.id)}` };
}

export async function makeAccount(
  userId: string,
  overrides: { name?: string; type?: string; balance?: number } = {},
) {
  return prisma.account.create({
    data: {
      userId,
      name: overrides.name ?? 'Test Account',
      type: overrides.type ?? 'BANK',
      balance: overrides.balance ?? 0,
    },
  });
}
