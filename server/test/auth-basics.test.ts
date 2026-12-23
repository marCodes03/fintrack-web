import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/prisma';
import { resetDb, makeUser } from './helpers';

describe('GET /api/accounts', () => {
  beforeEach(resetDb);
  afterAll(() => prisma.$disconnect());

  it('returns 401 without a cookie', async () => {
    const res = await request(app).get('/api/accounts');
    expect(res.status).toBe(401);
  });

  it('returns 200 with a valid cookie', async () => {
    const user = await makeUser();
    const res = await request(app).get('/api/accounts').set('Cookie', user.cookie);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
