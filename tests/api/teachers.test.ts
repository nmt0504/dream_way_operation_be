import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { pool } from '../../src/db';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createTeacher,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

describe('/teachers', () => {
  it('admin creates a teacher without an account, then edits and retires them', async () => {
    const admin = await createUser();
    const created = await api()
      .post('/api/v1/teachers')
      .set(bearer(admin.token))
      .send({ full_name: 'Cô Lan', honorific: 'co', subject: 'Toán' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      full_name: 'Cô Lan',
      honorific: 'co',
      subject: 'Toán',
      status: 'active',
      user_id: null,
    });

    const id = created.body.data.id;
    const retired = await api()
      .patch(`/api/v1/teachers/${id}`)
      .set(bearer(admin.token))
      .send({ status: 'inactive' });
    expect(retired.body.data.status).toBe('inactive');

    const active = await api().get('/api/v1/teachers?status=active').set(bearer(admin.token));
    expect(active.body.meta.total).toBe(0);
  });

  it('staff can read but not write; teachers cannot read', async () => {
    const staff = await createUser({ role: 'staff' });
    const teacherUser = await createUser({ role: 'teacher' });
    const t = await createTeacher();

    expect((await api().get('/api/v1/teachers').set(bearer(staff.token))).status).toBe(200);
    expect((await api().get(`/api/v1/teachers/${t.id}`).set(bearer(staff.token))).status).toBe(200);
    const write = await api()
      .post('/api/v1/teachers')
      .set(bearer(staff.token))
      .send({ full_name: 'X', honorific: 'co' });
    expect(write.status).toBe(403);
    expect((await api().get('/api/v1/teachers').set(bearer(teacherUser.token))).status).toBe(403);
  });

  it('profile lists the classes the teacher teaches, limited to the viewer branches', async () => {
    const [q3, q7] = [await createBranch('Q.3'), await createBranch('Q.7')];
    const t = await createTeacher();
    await createClass(q3.id, 'Toán 9A', [t.id]);
    await createClass(q7.id, 'Toán 8B', [t.id]);
    const admin = await createUser();
    const staff = await createUser({ role: 'staff', branchIds: [q3.id] });

    const all = await api().get(`/api/v1/teachers/${t.id}`).set(bearer(admin.token));
    expect(all.body.data.classes.map((c: { name: string }) => c.name)).toEqual([
      'Toán 8B',
      'Toán 9A',
    ]);
    const scoped = await api().get(`/api/v1/teachers/${t.id}`).set(bearer(staff.token));
    expect(scoped.body.data.classes.map((c: { name: string }) => c.name)).toEqual(['Toán 9A']);
  });

  it('unknown teacher -> 404 TEACHER_NOT_FOUND', async () => {
    const admin = await createUser();
    const res = await api().get(`/api/v1/teachers/${crypto.randomUUID()}`).set(bearer(admin.token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('TEACHER_NOT_FOUND');
  });
});

describe('/teachers/:id/rates', () => {
  it('adds rates and lists the history newest first; same effective date -> 409 RATE_EXISTS', async () => {
    const admin = await createUser();
    const t = await createTeacher();
    const add = (body: object) =>
      api().post(`/api/v1/teachers/${t.id}/rates`).set(bearer(admin.token)).send(body);

    expect(
      (await add({ rate_type: 'hour', rate: 200_000, effective_from: '2026-01-01' })).status,
    ).toBe(201);
    expect(
      (await add({ rate_type: 'session', rate: 350_000, effective_from: '2026-06-01' })).status,
    ).toBe(201);

    const dup = await add({ rate_type: 'hour', rate: 250_000, effective_from: '2026-06-01' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'RATE_EXISTS', field: 'effective_from' });

    const list = await api().get(`/api/v1/teachers/${t.id}/rates`).set(bearer(admin.token));
    expect(list.body.data.map((r: { effective_from: string }) => r.effective_from)).toEqual([
      '2026-06-01',
      '2026-01-01',
    ]);
  });

  it('rates are admin only', async () => {
    const staff = await createUser({ role: 'staff' });
    const t = await createTeacher();
    const res = await api().get(`/api/v1/teachers/${t.id}/rates`).set(bearer(staff.token));
    expect(res.status).toBe(403);
  });
});
