import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

type U = { id: string; cookie: string };
let user: U, other: U;

const call = (m: 'get' | 'post' | 'put' | 'delete', u: U, url: string, body?: object) => {
  const r = (request(app) as any)[m](url).set('Cookie', u.cookie).set(CSRF_HEADERS);
  return body ? r.send(body) : r;
};
const row = (id: string) => prisma.account.findUniqueOrThrow({ where: { id } });

beforeEach(async () => {
  await resetDb();
  user = await makeUser();
  other = await makeUser();
});
afterAll(() => prisma.$disconnect());

describe('create', () => {
  it.each([
    ['no name', { type: 'BANK' }, 'Enter a name of 1 to 60 characters.'],
    ['blank name', { name: '  ', type: 'BANK' }, 'Enter a name of 1 to 60 characters.'],
    ['61 characters', { name: 'x'.repeat(61), type: 'BANK' }, 'Enter a name of 1 to 60 characters.'],
    ['unknown type', { name: 'A', type: 'WALLET' }, 'Choose a valid account type.'],
    ['3 decimals', { name: 'A', type: 'BANK', balance: 1.005 }, 'Enter a balance with up to 2 decimals.'],
    ['text balance', { name: 'A', type: 'BANK', balance: '12abc' }, 'Enter a balance with up to 2 decimals.'],
    ['negative bank', { name: 'A', type: 'BANK', balance: -1 }, "This kind of account can't start below zero."],
  ])('rejects %s', async (_l, body, message) => {
    const res = await call('post', user, '/api/accounts', body);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(message);
    expect(await prisma.account.count()).toBe(0);
  });

  it('accepts a card that starts negative and trims the name', async () => {
    const res = await call('post', user, '/api/accounts', { name: ' Visa ', type: 'CREDIT', balance: -250.5 });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Visa', balance: -250.5, currency: 'PHP' });
  });
});

describe('list, archive and restore', () => {
  it('hides archived accounts unless asked, and never shows another user\'s', async () => {
    const a = await makeAccount(user.id, { name: 'Active' });
    const b = await makeAccount(user.id, { name: 'Old' });
    await makeAccount(other.id, { name: 'Theirs' });
    expect((await call('delete', user, `/api/accounts/${b.id}`)).status).toBe(200);
    expect((await call('get', user, '/api/accounts')).body.data.map((x: any) => x.id)).toEqual([a.id]);
    const all = await call('get', user, '/api/accounts?includeArchived=true');
    expect(all.body.data.map((x: any) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect((await row(b.id)).archivedAt).not.toBeNull();
    expect((await call('post', user, `/api/accounts/${b.id}/restore`)).status).toBe(200);
    expect((await row(b.id)).archivedAt).toBeNull();
  });

  it('archives by POST /:id/archive as well as by DELETE, and 404s for another user', async () => {
    const a = await makeAccount(user.id, { name: 'ByPost' });
    const b = await makeAccount(user.id, { name: 'ByDelete' });
    const theirs = await makeAccount(other.id);
    expect((await call('post', user, `/api/accounts/${a.id}/archive`, {})).status).toBe(200);
    expect((await call('delete', user, `/api/accounts/${b.id}`)).status).toBe(200);
    expect((await row(a.id)).archivedAt).not.toBeNull();
    expect((await row(b.id)).archivedAt).not.toBeNull();
    expect((await call('post', user, `/api/accounts/${theirs.id}/archive`, {})).status).toBe(404);
    expect((await row(theirs.id)).archivedAt).toBeNull();
  });

  it('refuses an account name with a NUL character', async () => {
    const res = await call('post', user, '/api/accounts', { name: 'a\u0000b', type: 'BANK' });
    expect(res.status).toBe(400);
  });

  it('refuses to archive an account that still has money, to the centavo', async () => {
    const a = await makeAccount(user.id, { balance: 0.01 });
    const res = await call('delete', user, `/api/accounts/${a.id}`);
    expect(res.status).toBe(400);
    expect((await row(a.id)).archivedAt).toBeNull();
  });

  it('is 404 for another user\'s account', async () => {
    const theirs = await makeAccount(other.id);
    expect((await call('delete', user, `/api/accounts/${theirs.id}`)).status).toBe(404);
    expect((await call('post', user, `/api/accounts/${theirs.id}/restore`)).status).toBe(404);
    expect((await call('put', user, `/api/accounts/${theirs.id}`, { name: 'x' })).status).toBe(404);
  });

  it('an archived account cannot be edited or used for new money', async () => {
    const a = await makeAccount(user.id, { balance: 0 });
    await call('delete', user, `/api/accounts/${a.id}`);
    const edit = await call('put', user, `/api/accounts/${a.id}`, { name: 'New name' });
    expect([edit.status, edit.body.code]).toEqual([409, 'ACCOUNT_ARCHIVED']);
    const tx = await call('post', user, '/api/transactions', { description: 'x', amount: 1, type: 'INCOME', category: 'Salary', accountId: a.id });
    expect([tx.status, tx.body.code]).toEqual([409, 'ACCOUNT_ARCHIVED']);
  });
});

describe('edit', () => {
  it('a rename with no balance records nothing and keeps the balance', async () => {
    const a = await makeAccount(user.id, { name: 'Old', balance: 100 });
    const res = await call('put', user, `/api/accounts/${a.id}`, { name: 'New', type: 'BANK' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'New', balance: 100 });
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('a rename that resends the same balance records no fake adjustment', async () => {
    const a = await makeAccount(user.id, { balance: 100 });
    const res = await call('put', user, `/api/accounts/${a.id}`, { name: 'New', balance: 100, expectedBalance: 100 });
    expect(res.status).toBe(200);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('changing the balance records an adjustment and moves the balance together', async () => {
    const a = await makeAccount(user.id, { name: 'Bank', balance: 100 });
    const up = await call('put', user, `/api/accounts/${a.id}`, { balance: 150.25, expectedBalance: 100 });
    expect(up.status).toBe(200);
    expect((await row(a.id)).balance).toBe(150.25);
    const down = await call('put', user, `/api/accounts/${a.id}`, { balance: 50, expectedBalance: 150.25 });
    expect(down.status).toBe(200);
    const adj = await prisma.transaction.findMany({ where: { accountId: a.id }, orderBy: { date: 'asc' } });
    expect(adj.map(t => [t.type, t.amount, t.category])).toEqual([['INCOME', 50.25, 'Adjustment'], ['EXPENSE', 100.25, 'Adjustment']]);
    expect((await row(a.id)).balance).toBe(50);
  });

  it('409 BALANCE_CHANGED when the balance moved since the form opened, and nothing changes', async () => {
    const a = await makeAccount(user.id, { balance: 100 });
    const res = await call('put', user, `/api/accounts/${a.id}`, { balance: 500, expectedBalance: 90 });
    expect([res.status, res.body.code]).toEqual([409, 'BALANCE_CHANGED']);
    expect(res.body.message).toBe('This account changed since you opened it. Check the new balance and try again.');
    expect((await row(a.id)).balance).toBe(100);
    expect(await prisma.transaction.count()).toBe(0);
    const missing = await call('put', user, `/api/accounts/${a.id}`, { balance: 500 });
    expect(missing.status).toBe(409);
  });

  it('two edits from the same starting balance cannot both win', async () => {
    const a = await makeAccount(user.id, { balance: 100 });
    const results = await Promise.all([200, 300].map(b => call('put', user, `/api/accounts/${a.id}`, { balance: b, expectedBalance: 100 })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.transaction.count()).toBe(1);
    const winner = results.find(r => r.status === 200)!;
    expect((await row(a.id)).balance).toBe(winner.body.data.balance);
  });

  it('a non-credit account cannot be set below zero', async () => {
    const a = await makeAccount(user.id, { balance: 100 });
    const res = await call('put', user, `/api/accounts/${a.id}`, { balance: -5, expectedBalance: 100 });
    expect(res.status).toBe(400);
    expect((await row(a.id)).balance).toBe(100);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('switching to or from CREDIT needs a zero balance', async () => {
    const a = await makeAccount(user.id, { balance: 10 });
    const res = await call('put', user, `/api/accounts/${a.id}`, { type: 'CREDIT' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Set the balance to zero before changing this account's type.");
    const zero = await makeAccount(user.id, { balance: 0 });
    expect((await call('put', user, `/api/accounts/${zero.id}`, { type: 'CREDIT' })).status).toBe(200);
  });

  it('rejects an invalid name, type or balance', async () => {
    const a = await makeAccount(user.id, { balance: 10 });
    for (const body of [{ name: '' }, { type: 'NOPE' }, { balance: 1.005, expectedBalance: 10 }]) {
      expect((await call('put', user, `/api/accounts/${a.id}`, body)).status).toBe(400);
    }
  });
});
