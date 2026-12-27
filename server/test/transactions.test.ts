import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, makeAccount, CSRF_HEADERS } from './helpers';

type U = { id: string; cookie: string };
let user: U, other: U;
let bank: { id: string }, cash: { id: string }, piggy: { id: string }, card: { id: string };

const post = (u: U, body: object) => request(app).post('/api/transactions').set('Cookie', u.cookie).set(CSRF_HEADERS).send(body);
const put = (u: U, id: string, body: object) => request(app).put(`/api/transactions/${id}`).set('Cookie', u.cookie).set(CSRF_HEADERS).send(body);
const del = (u: U, id: string) => request(app).delete(`/api/transactions/${id}`).set('Cookie', u.cookie).set(CSRF_HEADERS);
const bulk = (u: U, ids: unknown) => request(app).post('/api/transactions/bulk-delete').set('Cookie', u.cookie).set(CSRF_HEADERS).send({ ids });
const bal = async (a: { id: string }) => (await prisma.account.findUniqueOrThrow({ where: { id: a.id } })).balance;

const expense = (o: object = {}) => ({ description: 'Lunch', amount: 100, type: 'EXPENSE', category: 'Food', accountId: bank.id, ...o });

beforeEach(async () => {
  await resetDb();
  user = await makeUser();
  other = await makeUser();
  bank = await makeAccount(user.id, { name: 'Bank', type: 'BANK', balance: 1000 });
  cash = await makeAccount(user.id, { name: 'Cash', type: 'CASH', balance: 500 });
  piggy = await makeAccount(user.id, { name: 'Piggy', type: 'SAVINGS', balance: 0 });
  card = await makeAccount(user.id, { name: 'Card', type: 'CREDIT', balance: -200 });
});
afterAll(() => prisma.$disconnect());

describe('validation (POST)', () => {
  it.each([
    ['type missing', { type: undefined }, 'Choose a valid transaction type.'],
    ['type unknown', { type: 'GIFT' }, 'Choose a valid transaction type.'],
    ['amount "12abc"', { amount: '12abc' }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount -5', { amount: -5 }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount 0', { amount: 0 }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount "NaN"', { amount: 'NaN' }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount "1e999"', { amount: '1e999' }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount 10.005', { amount: 10.005 }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount too large', { amount: 1000000000 }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['amount missing', { amount: undefined }, 'Enter an amount above 0, with up to 2 decimals.'],
    ['title blank', { description: '   ' }, 'Enter a title.'],
    ['title too long', { description: 'x'.repeat(201) }, 'Enter a title.'],
    ['account missing', { accountId: undefined }, 'Choose an account.'],
    ['date invalid', { expenseDate: 'tomorrow' }, 'Enter a valid date.'],
    ['date that does not exist', { expenseDate: '2026-02-31' }, 'Enter a valid date.'],
    ['title with a NUL character', { description: 'a\u0000b' }, 'Enter a title.'],
    ['category with a NUL character', { category: 'a\u0000b' }, 'Choose a category.'],
    ['account ID with a NUL character', { accountId: 'a\u0000b' }, 'Choose an account.'],
    ['request id with a NUL character', { clientRequestId: 'request\u00000001' }, 'Invalid request ID.'],
    ['expense type invalid', { expenseType: 'SOMETIMES' }, 'Choose fixed or variable.'],
    ['request id too short', { clientRequestId: 'abc' }, 'Invalid request ID.'],
    ['transfer without destination', { type: 'TRANSFER' }, 'Choose two different accounts.'],
    ['transfer to itself', { type: 'TRANSFER', toAccountId: 'SAME' }, 'Choose two different accounts.'],
    ['savings without destination', { type: 'SAVINGS' }, 'Choose two different accounts.'],
    ['transfer fee negative', { type: 'TRANSFER', toAccountId: 'CASH', transferFee: -1 }, 'Enter a fee of 0 or more.'],
    ['transfer fee 3 decimals', { type: 'TRANSFER', toAccountId: 'CASH', transferFee: 1.005 }, 'Enter a fee of 0 or more.'],
  ])('rejects %s', async (_l, patch: any, message) => {
    const body: any = expense({ ...patch });
    if (body.toAccountId === 'SAME') body.toAccountId = bank.id;
    if (body.toAccountId === 'CASH') body.toAccountId = cash.id;
    const res = await post(user, body);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(message);
    expect(await bal(bank)).toBe(1000);
    expect(await prisma.transaction.count()).toBe(0);
  });

  it('rejects an infinite amount sent as raw JSON (1e999)', async () => {
    const res = await request(app).post('/api/transactions').set('Cookie', user.cookie).set(CSRF_HEADERS)
      .set('Content-Type', 'application/json')
      .send(`{"description":"x","type":"EXPENSE","accountId":"${bank.id}","amount":1e999}`);
    expect(res.status).toBe(400);
  });

  it('accepts numeric text and trims the title; forces fee, destination and expense type by type', async () => {
    const res = await post(user, expense({ amount: '12.50', description: '  Snack  ', transferFee: 5, toAccountId: cash.id, expenseType: undefined }));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ description: 'Snack', amount: 12.5, transferFee: 0, toAccountId: null, expenseType: 'VARIABLE' });
    const inc = await post(user, { description: 'Pay', amount: 10, type: 'INCOME', category: 'Salary', accountId: bank.id, expenseType: 'FIXED' });
    expect(inc.body.data.expenseType).toBeNull();
  });
});

describe('every type through create, edit and delete', () => {
  const kinds = [
    ['INCOME', {}, [1100, 500, 0]],
    ['EXPENSE', {}, [900, 500, 0]],
    ['TRANSFER', { toAccountId: 'cash', transferFee: 15 }, [885, 600, 0]],
    ['SAVINGS', { toAccountId: 'piggy' }, [900, 500, 100]],
  ] as const;

  it.each(kinds)('%s', async (type, extra: any, afterCreate) => {
    const body = expense({ type, toAccountId: extra.toAccountId === 'cash' ? cash.id : extra.toAccountId === 'piggy' ? piggy.id : undefined, transferFee: extra.transferFee });
    const created = await post(user, body);
    expect(created.status).toBe(201);
    expect([await bal(bank), await bal(cash), await bal(piggy)]).toEqual(afterCreate);

    // Title-only edit: sending the stored values back moves no money.
    const stored = created.body.data;
    const same = await put(user, stored.id, {
      description: 'Renamed', amount: stored.amount, type, category: stored.category, accountId: stored.accountId,
      toAccountId: stored.toAccountId ?? '', transferFee: stored.transferFee, expenseType: stored.expenseType,
    });
    expect(same.status).toBe(200);
    expect(same.body.data.description).toBe('Renamed');
    expect([await bal(bank), await bal(cash), await bal(piggy)]).toEqual(afterCreate);

    // Amount edit: balances follow.
    const bigger = await put(user, stored.id, { amount: 200 });
    expect(bigger.status).toBe(200);
    const effects = { INCOME: [1200, 500, 0], EXPENSE: [800, 500, 0], TRANSFER: [785, 700, 0], SAVINGS: [800, 500, 200] } as const;
    expect([await bal(bank), await bal(cash), await bal(piggy)]).toEqual(effects[type]);

    const gone = await del(user, stored.id);
    expect(gone.status).toBe(200);
    expect([await bal(bank), await bal(cash), await bal(piggy)]).toEqual([1000, 500, 0]);
    expect((await del(user, stored.id)).status).toBe(404);
  });

  it('refuses to change the type', async () => {
    const t = (await post(user, expense())).body.data;
    const res = await put(user, t.id, { type: 'INCOME' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("The type can't change after saving.");
  });

  it('rejects a bad PUT field without changing anything', async () => {
    const t = (await post(user, expense())).body.data;
    for (const body of [{ amount: '12abc' }, { amount: 10.005 }, { amount: 0 }, { description: '' }, { expenseDate: 'x' }, { accountId: '' }]) {
      expect((await put(user, t.id, body)).status).toBe(400);
    }
    expect(await bal(bank)).toBe(900);
  });

  it('moves the money when the account changes', async () => {
    const t = (await post(user, expense())).body.data;
    await put(user, t.id, { accountId: cash.id });
    expect([await bal(bank), await bal(cash)]).toEqual([1000, 400]);
  });

  it('blocks an edit that would overdraw, and keeps everything', async () => {
    const t = (await post(user, expense())).body.data;
    const res = await put(user, t.id, { amount: 1500 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INSUFFICIENT_BALANCE');
    expect(await bal(bank)).toBe(900);
  });

  it('lets a credit card go further negative', async () => {
    const res = await post(user, expense({ accountId: card.id, amount: 5000 }));
    expect(res.status).toBe(201);
    expect(await bal(card)).toBe(-5200);
  });
});

describe('ownership and repeats', () => {
  it("another user's transaction is 404 for edit, delete and bulk delete", async () => {
    const t = (await post(user, expense())).body.data;
    expect((await put(other, t.id, { description: 'Hacked' })).status).toBe(404);
    expect((await del(other, t.id)).status).toBe(404);
    const b = await bulk(other, [t.id]);
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ deletedCount: 0, skippedIds: [t.id] });
    expect(await prisma.transaction.count()).toBe(1);
    expect(await bal(bank)).toBe(900);
  });

  it("another user's account cannot be used", async () => {
    const theirs = await makeAccount(other.id, { balance: 1000 });
    expect((await post(user, expense({ accountId: theirs.id }))).status).toBe(404);
    const t = (await post(user, expense())).body.data;
    expect((await put(user, t.id, { accountId: theirs.id })).status).toBe(404);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: theirs.id } })).balance).toBe(1000);
  });

  it('a repeated clientRequestId returns the first record with 200 and moves money once', async () => {
    const a = await post(user, expense({ clientRequestId: 'request-0001' }));
    const b = await post(user, expense({ clientRequestId: 'request-0001' }));
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(await bal(bank)).toBe(900);
  });

  it('records whose account was deleted keep title edits but refuse money changes and delete', async () => {
    const t = (await post(user, expense({ type: 'SAVINGS', toAccountId: piggy.id }))).body.data;
    await prisma.account.delete({ where: { id: piggy.id } });
    const title = await put(user, t.id, { description: 'Still ok', toAccountId: '', accountId: bank.id, amount: 100 });
    expect(title.status).toBe(200);
    const amt = await put(user, t.id, { amount: 5 });
    expect([amt.status, amt.body.code]).toEqual([409, 'UNLINKED']);
    const d = await del(user, t.id);
    expect([d.status, d.body.code]).toEqual([409, 'UNLINKED']);
    expect(await bal(bank)).toBe(900);
  });
});

describe('bulk delete', () => {
  it('is one net change: all or nothing', async () => {
    const inc = (await post(user, { description: 'Pay', amount: 500, type: 'INCOME', category: 'Salary', accountId: bank.id })).body.data;
    const exp = (await post(user, expense({ amount: 1200 }))).body.data;
    expect(await bal(bank)).toBe(300);
    const blocked = await bulk(user, [inc.id]);
    expect([blocked.status, blocked.body.code]).toEqual([400, 'INSUFFICIENT_BALANCE']);
    expect(await prisma.transaction.count()).toBe(2);
    const ok = await bulk(user, [inc.id, exp.id, 'missing-id']);
    expect(ok.body).toMatchObject({ success: true, deletedCount: 2, skippedIds: ['missing-id'] });
    expect(await bal(bank)).toBe(1000);
  });

  it('rejects empty lists, non-text IDs and more than 500 IDs', async () => {
    expect((await bulk(user, [])).status).toBe(400);
    expect((await bulk(user, [1])).status).toBe(400);
    expect((await bulk(user, Array.from({ length: 501 }, (_, i) => `id-${i}`))).status).toBe(400);
  });
});

describe('edits from pages that are out of date (A1)', () => {
  it('refuses a PUT without the client header and changes nothing', async () => {
    const created = await post(user, expense());
    const before = await bal(bank);
    const res = await request(app).put(`/api/transactions/${created.body.data.id}`)
      .set('Cookie', user.cookie).set({ 'X-Requested-With': 'fintrack' }).send({ amount: 500 });
    expect([res.status, res.body.code]).toEqual([409, 'CLIENT_OUTDATED']);
    expect(await bal(bank)).toBe(before);
    expect(Number((await prisma.transaction.findUniqueOrThrow({ where: { id: created.body.data.id } })).amount)).toBe(100);
  });

  it('refuses an older client number', async () => {
    const created = await post(user, expense());
    const res = await request(app).put(`/api/transactions/${created.body.data.id}`)
      .set('Cookie', user.cookie).set({ 'X-Requested-With': 'fintrack', 'X-FinTrack-Client': '1' }).send({ description: 'x' });
    expect(res.status).toBe(409);
  });
});

describe('a repeated request ID with different details (A3)', () => {
  const id = 'request-0002';

  it('the same details give 200; any different detail gives 409 and the balance moves once', async () => {
    const first = await post(user, expense({ clientRequestId: id, expenseDate: '2026-03-05' }));
    expect(first.status).toBe(201);
    expect((await post(user, expense({ clientRequestId: id, expenseDate: '2026-03-05' }))).status).toBe(200);
    for (const change of [{ amount: 1000 }, { description: 'Dinner' }, { category: 'Fun' }, { expenseDate: '2026-03-06' }]) {
      const res = await post(user, expense({ clientRequestId: id, expenseDate: '2026-03-05', ...change }));
      expect([res.status, res.body.code]).toEqual([409, 'REQUEST_ID_REUSED']);
    }
    expect(await bal(bank)).toBe(900);
    expect(await prisma.transaction.count()).toBe(1);
  });

  it('five parallel requests with one ID and different amounts give one 201 and four 409', async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map(n => post(user, expense({ clientRequestId: 'request-0003', amount: n * 10 }))));
    const statuses = results.map(r => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    expect(await prisma.transaction.count()).toBe(1);
    const kept = Number((await prisma.transaction.findFirstOrThrow()).amount);
    expect(await bal(bank)).toBe(1000 - kept);
  });
});

describe('small validation fixes (B)', () => {
  it('a title or category equal to the stored one is not checked again', async () => {
    const t = (await post(user, expense())).body.data;
    // Simulate an old record that today's rules would refuse.
    await prisma.transaction.update({ where: { id: t.id }, data: { description: 'x'.repeat(250), category: '' } });
    const res = await put(user, t.id, { description: 'x'.repeat(250), category: '', amount: 100 });
    expect(res.status).toBe(200);
    const bad = await put(user, t.id, { description: 'y'.repeat(250) });
    expect(bad.status).toBe(400);
  });

  it('PUT rejects NUL characters and dates that do not exist', async () => {
    const t = (await post(user, expense())).body.data;
    for (const body of [{ description: 'a\u0000b' }, { category: 'a\u0000b' }, { accountId: 'a\u0000b' }, { expenseDate: '2026-02-31' }]) {
      expect((await put(user, t.id, body)).status).toBe(400);
    }
  });
});

describe('NUL characters in IDs (Task 2.5)', () => {
  it('PUT and DELETE with a NUL in the :id give 404 NOT_FOUND, not 500', async () => {
    const p = await put(user, 'a%00b', { description: 'x' });
    expect([p.status, p.body.code]).toEqual([404, 'NOT_FOUND']);
    const d = await del(user, 'a%00b');
    expect([d.status, d.body.code]).toEqual([404, 'NOT_FOUND']);
  });

  it('bulk-delete with a NUL in an ID gives 400 and deletes nothing', async () => {
    const t = (await post(user, expense())).body.data;
    const res = await bulk(user, [t.id, 'a\u0000b']);
    expect([res.status, res.body.message]).toEqual([400, 'Invalid transaction IDs.']);
    expect(await prisma.transaction.count()).toBe(1);
  });
});
