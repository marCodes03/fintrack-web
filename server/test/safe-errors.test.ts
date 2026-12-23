import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import request from 'supertest';
import { Prisma } from '@prisma/client';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser, CSRF_HEADERS } from './helpers';

describe('safe database error responses', () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => prisma.$disconnect());

  it('never shows the error text on a 500', async () => {
    const user = await makeUser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.review, 'findMany').mockRejectedValue(new Error('connect to secret-host:5432 failed'));
    const res = await request(app).get('/api/reviews').set('Cookie', user.cookie);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ success: false, message: 'Failed to retrieve reviews. Please try again.' });
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
  });

  it('never shows a Prisma error message on a failed save', async () => {
    const user = await makeUser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.review, 'create').mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed on secret-host', { code: 'P2002', clientVersion: 'x' }),
    );
    const res = await request(app).post('/api/reviews').set('Cookie', user.cookie).set(CSRF_HEADERS)
      .send({ rating: 5, comment: 'Great' });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
  });

  it('returns 503 DB_UNAVAILABLE when the database cannot be reached', async () => {
    const user = await makeUser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.review, 'findMany').mockRejectedValue(
      new Prisma.PrismaClientInitializationError("Can't reach database server at secret-host:5432", 'x', 'P1001'),
    );
    const res = await request(app).get('/api/reviews').set('Cookie', user.cookie);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      success: false,
      code: 'DB_UNAVAILABLE',
      message: "We can't reach your data right now. Try again in a moment.",
    });
  });

  it('health returns 503 without error details when the query fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('secret-host unreachable'));
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('error');
    expect(res.body.database).toBe('Unavailable');
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
    expect(res.body.error).toBeUndefined();
  });
});
