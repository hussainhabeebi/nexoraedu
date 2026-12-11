/** Lead import (Excel/CSV rows mapped on the client): dry run, matching, duplicates, assignment. */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://nexora:nexora@localhost:5432/nexora_test?schema=public';
const { createApp } = await import('../src/app');
const { prisma } = await import('../src/lib/prisma');
const app = createApp();

async function login(identifier: string) {
  const r = await request(app).post('/api/v1/auth/login').send({ identifier, password: 'Admin@12345' });
  expect(r.status).toBe(200);
  return `Bearer ${r.body.accessToken}`;
}
let admin = '';
let counselor = '';
const stamp = String(Date.now()).slice(-6);
const ph = (n: number) => `98${stamp}${String(n).padStart(2, '0')}`;

beforeAll(async () => {
  [admin, counselor] = await Promise.all([login('admin'), login('counselor1')]);
});

describe('lead import', () => {
  it('dry run validates, matches course/source, flags duplicates and repeats without saving', async () => {
    const course = await prisma.course.findFirstOrThrow();
    const before = await prisma.lead.count();
    const rows = [
      { _row: 2, name: 'Import', last_name: 'One', phone: ph(1), email: 'not-an-email', course: course.code.toLowerCase(), source: 'Google Ads' },
      { _row: 3, name: 'Import Two', phone: `+91 ${ph(2)}`, course: 'Underwater basket weaving', source: 'carrier pigeon' },
      { _row: 4, name: 'Repeat', phone: ph(1) },
      { _row: 5, name: '', phone: '12' },
    ];
    const r = await request(app).post('/api/v1/crm/leads/import').set('Authorization', admin).send({ dryRun: true, rows });
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.report.map((x: any) => [x.row, x]));
    expect(by[2].status).toBe('ready');
    expect(by[2].warnings.join()).toMatch(/Email .* invalid/);
    expect(by[3].status).toBe('ready');
    expect(by[3].warnings.join()).toMatch(/Course .* not found/);
    expect(by[3].warnings.join()).toMatch(/Source .* not in the source list/);
    expect(by[4]).toMatchObject({ status: 'skipped', message: expect.stringMatching(/row 2/) });
    expect(by[5].status).toBe('error');
    expect(by[5].message).toMatch(/Name is missing.*Phone/);
    expect(await prisma.lead.count()).toBe(before);
  });

  it('imports with defaults and assignment, then skips or merges duplicates', async () => {
    const course = await prisma.course.findFirstOrThrow();
    const owner = await prisma.user.findFirstOrThrow({ where: { username: 'counselor1' } });
    const rows = [{ _row: 2, name: 'Import Three', phone: ph(3), city: 'Kochi' }];
    const r = await request(app).post('/api/v1/crm/leads/import').set('Authorization', admin)
      .send({ rows, fileName: 'fair.xlsx', defaults: { source: 'event', courseId: course.id, assign: 'user', ownerId: owner.id } });
    expect(r.body.summary).toEqual({ created: 1 });
    const lead = await prisma.lead.findFirstOrThrow({ where: { id: r.body.report[0].leadId }, include: { activities: true } });
    expect(lead).toMatchObject({ source: 'event', courseId: course.id, ownerId: owner.id, city: 'Kochi' });
    expect(lead.activities.some((a) => a.content.includes('fair.xlsx, row 2'))).toBe(true);

    const dry = await request(app).post('/api/v1/crm/leads/import').set('Authorization', admin).send({ dryRun: true, rows: [{ name: 'Again', phone: ph(3) }] });
    expect(dry.body.report[0]).toMatchObject({ status: 'duplicate', existing: { code: lead.code } });
    const skip = await request(app).post('/api/v1/crm/leads/import').set('Authorization', admin).send({ rows: [{ name: 'Again', phone: ph(3) }] });
    expect(skip.body.summary).toEqual({ skipped: 1 });
    const merge = await request(app).post('/api/v1/crm/leads/import').set('Authorization', admin).send({ duplicates: 'merge', rows: [{ name: 'Again', phone: ph(3), email: `imp${stamp}@example.com`, notes: 'Met at fair' }] });
    expect(merge.body.summary).toEqual({ merged: 1 });
    const merged = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(merged.email).toBe(`imp${stamp}@example.com`);
    expect(merged.notes).toContain('Met at fair');
  });

  it('counselors always own what they import; assigning to others is refused', async () => {
    const me = await prisma.user.findFirstOrThrow({ where: { username: 'counselor1' } });
    const other = await prisma.user.findFirstOrThrow({ where: { username: 'admin' } });
    const bad = await request(app).post('/api/v1/crm/leads/import').set('Authorization', counselor).send({ rows: [{ name: 'X', phone: ph(4) }], defaults: { assign: 'user', ownerId: other.id } });
    expect(bad.status).toBe(400);
    const r = await request(app).post('/api/v1/crm/leads/import').set('Authorization', counselor).send({ rows: [{ name: 'Import Four', phone: ph(4), owner: 'admin' }], defaults: { assign: 'column' } });
    expect(r.body.summary).toEqual({ created: 1 });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: r.body.report[0].leadId } })).ownerId).toBe(me.id);
  });
});
