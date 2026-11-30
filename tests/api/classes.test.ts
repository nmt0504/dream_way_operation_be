import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { classSchedules } from '../../src/db/schema';
import { todayVN } from '../../src/lib/dates';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createRoom,
  createTeacher,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

const names = (body: { data: { name: string }[] }) => body.data.map((c) => c.name);

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const q7 = await createBranch('Cơ sở Q.7');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const lanUser = await createUser({ role: 'teacher' });
  const namUser = await createUser({ role: 'teacher' });
  const lan = await createTeacher('Cô Lan', { userId: lanUser.id });
  const nam = await createTeacher('Thầy Nam', { userId: namUser.id });
  return { q3, q7, admin, staff, lanUser, namUser, lan, nam };
}

const schedule = (teacherId: string, extra: object = {}) => ({
  weekday: 2,
  start_time: '18:00',
  duration_min: 90,
  teacher_id: teacherId,
  ...extra,
});

describe('POST /classes', () => {
  it('creates a class with two teachers and fixed schedules; both teachers see it', async () => {
    const { q3, staff, lan, nam, lanUser, namUser } = await setup();
    const room = await createRoom(q3.id, 'P.101');

    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(staff.token))
      .send({
        branch_id: q3.id,
        name: 'Toán 9A',
        fee_amount: 1_200_000,
        fee_cycle: 'month',
        due_day: 5,
        teacher_ids: [lan.id, nam.id],
        schedules: [
          schedule(lan.id, { room_id: room.id }),
          schedule(nam.id, { weekday: 5, start_time: '08:30' }),
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Toán 9A',
      fee_amount: 1_200_000,
      fee_cycle: 'month',
      due_day: 5,
      status: 'open',
    });
    expect(res.body.data.teachers).toHaveLength(2);

    const schedules = await api()
      .get(`/api/v1/classes/${res.body.data.id}/schedules`)
      .set(bearer(staff.token));
    expect(schedules.body.data).toMatchObject([
      {
        weekday: 2,
        start_time: '18:00',
        room_id: room.id,
        teacher_id: lan.id,
        valid_from: todayVN(),
      },
      { weekday: 5, start_time: '08:30', teacher_id: nam.id },
    ]);

    for (const u of [lanUser, namUser]) {
      const list = await api().get('/api/v1/classes').set(bearer(u.token));
      expect(names(list.body)).toEqual(['Toán 9A']);
    }
  });

  it('schedule teacher must teach the class (409 SCHEDULE_TEACHER_NOT_IN_CLASS), nothing is saved', async () => {
    const { q3, admin, lan, nam } = await setup();
    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(admin.token))
      .send({
        branch_id: q3.id,
        name: 'Lý 8',
        fee_amount: 0,
        teacher_ids: [lan.id],
        schedules: [schedule(nam.id)],
      });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'SCHEDULE_TEACHER_NOT_IN_CLASS',
      field: 'teacher_id',
    });

    const list = await api().get('/api/v1/classes').set(bearer(admin.token));
    expect(list.body.meta.total).toBe(0);
  });

  it('room must belong to the class branch (409 ROOM_NOT_IN_BRANCH)', async () => {
    const { q3, q7, admin, lan } = await setup();
    const otherRoom = await createRoom(q7.id, 'P.701');
    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(admin.token))
      .send({
        branch_id: q3.id,
        name: 'Hóa 9',
        fee_amount: 0,
        teacher_ids: [lan.id],
        schedules: [schedule(lan.id, { room_id: otherRoom.id })],
      });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'ROOM_NOT_IN_BRANCH', field: 'room_id' });
  });

  it('inactive teachers cannot be assigned (422 TEACHER_INACTIVE)', async () => {
    const { q3, admin } = await setup();
    const retired = await createTeacher('Cô Hà', { status: 'inactive' });
    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(admin.token))
      .send({ branch_id: q3.id, name: 'Văn 9', fee_amount: 0, teacher_ids: [retired.id] });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'TEACHER_INACTIVE', field: 'teacher_ids' });
  });

  it('staff cannot create a class in an unassigned branch (403 BRANCH_NOT_ASSIGNED)', async () => {
    const { q7, staff } = await setup();
    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(staff.token))
      .send({ branch_id: q7.id, name: 'X', fee_amount: 0 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BRANCH_NOT_ASSIGNED');
  });

  it('teachers cannot create classes (403 FORBIDDEN)', async () => {
    const { q3, lanUser } = await setup();
    const res = await api()
      .post('/api/v1/classes')
      .set(bearer(lanUser.token))
      .send({ branch_id: q3.id, name: 'X', fee_amount: 0 });
    expect(res.status).toBe(403);
  });
});

describe('GET /classes visibility', () => {
  it('teacher only sees own classes, without fee data; other classes are 404', async () => {
    const { q3, lan, lanUser } = await setup();
    const own = await createClass(q3.id, 'Toán 9A', [lan.id]);
    const other = await createClass(q3.id, 'Anh 7');

    const list = await api().get('/api/v1/classes').set(bearer(lanUser.token));
    expect(names(list.body)).toEqual(['Toán 9A']);
    expect(list.body.data[0]).not.toHaveProperty('fee_amount');

    const detail = await api().get(`/api/v1/classes/${own.id}`).set(bearer(lanUser.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data).not.toHaveProperty('fee_cycle');

    const hidden = await api().get(`/api/v1/classes/${other.id}`).set(bearer(lanUser.token));
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('CLASS_NOT_FOUND');
  });

  it('staff sees classes of their branches; filters by teacher and status', async () => {
    const { q3, q7, staff, lan } = await setup();
    await createClass(q3.id, 'Toán 9A', [lan.id]);
    await createClass(q3.id, 'Anh 7');
    const otherBranch = await createClass(q7.id, 'Lý 8');

    expect(names((await api().get('/api/v1/classes').set(bearer(staff.token))).body)).toEqual([
      'Anh 7',
      'Toán 9A',
    ]);
    const byTeacher = await api()
      .get(`/api/v1/classes?teacher_id=${lan.id}`)
      .set(bearer(staff.token));
    expect(names(byTeacher.body)).toEqual(['Toán 9A']);
    expect(
      (await api().get(`/api/v1/classes/${otherBranch.id}`).set(bearer(staff.token))).status,
    ).toBe(404);
    expect(
      (await api().get(`/api/v1/classes?branch_id=${q7.id}`).set(bearer(staff.token))).status,
    ).toBe(403);
  });
});

describe('PATCH /classes/:id', () => {
  it('saves fee config and closes the class', async () => {
    const { q3, staff } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A');
    const res = await api()
      .patch(`/api/v1/classes/${klass.id}`)
      .set(bearer(staff.token))
      .send({ fee_amount: 3_000_000, fee_cycle: 'course', due_day: 15, status: 'closed' });
    expect(res.body.data).toMatchObject({
      fee_amount: 3_000_000,
      fee_cycle: 'course',
      due_day: 15,
      status: 'closed',
    });
  });

  it('moving a class whose schedule uses a room of the old branch -> 409 CLASS_BRANCH_HAS_ROOMS', async () => {
    const { q3, q7, admin, lan } = await setup();
    const room = await createRoom(q3.id, 'P.101');
    const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
    await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id, { room_id: room.id }));

    const res = await api()
      .patch(`/api/v1/classes/${klass.id}`)
      .set(bearer(admin.token))
      .send({ branch_id: q7.id });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CLASS_BRANCH_HAS_ROOMS', field: 'branch_id' });

    // moving the room instead is blocked the same way
    const moveRoom = await api()
      .patch(`/api/v1/rooms/${room.id}`)
      .set(bearer(admin.token))
      .send({ branch_id: q7.id });
    expect(moveRoom.status).toBe(409);
    expect(moveRoom.body.error.code).toBe('ROOM_BRANCH_IN_USE');
  });
});

describe('PUT /classes/:id/teachers', () => {
  it('replaces teachers; removing one who still teaches a schedule is allowed', async () => {
    const { q3, admin, lan, nam } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
    await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id));

    const res = await api()
      .put(`/api/v1/classes/${klass.id}/teachers`)
      .set(bearer(admin.token))
      .send({ teacher_ids: [nam.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.map((t: { id: string }) => t.id)).toEqual([nam.id]);
  });

  it('adding an inactive teacher -> 422 TEACHER_INACTIVE', async () => {
    const { q3, admin } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A');
    const retired = await createTeacher('Cô Hà', { status: 'inactive' });
    const res = await api()
      .put(`/api/v1/classes/${klass.id}/teachers`)
      .set(bearer(admin.token))
      .send({ teacher_ids: [retired.id] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TEACHER_INACTIVE');
  });
});

describe('/schedules/:id', () => {
  it('edits a schedule; teacher must be a class teacher', async () => {
    const { q3, admin, lan, nam } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
    const created = await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id));
    const id = created.body.data.id;

    const ok = await api()
      .patch(`/api/v1/schedules/${id}`)
      .set(bearer(admin.token))
      .send({ start_time: '19:15', duration_min: 120 });
    expect(ok.body.data).toMatchObject({ start_time: '19:15', duration_min: 120 });

    const bad = await api()
      .patch(`/api/v1/schedules/${id}`)
      .set(bearer(admin.token))
      .send({ teacher_id: nam.id });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('SCHEDULE_TEACHER_NOT_IN_CLASS');
  });

  it('DELETE ends a running schedule today and removes one that has not started', async () => {
    const { q3, admin, lan } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
    const running = await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id, { valid_from: '2026-01-01' }));
    const future = await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id, { valid_from: '2099-01-01' }));

    expect(
      (await api().delete(`/api/v1/schedules/${running.body.data.id}`).set(bearer(admin.token)))
        .status,
    ).toBe(204);
    expect(
      (await api().delete(`/api/v1/schedules/${future.body.data.id}`).set(bearer(admin.token)))
        .status,
    ).toBe(204);

    const rows = await db.select().from(classSchedules).where(eq(classSchedules.classId, klass.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.validTo).toBe(todayVN());
  });

  it('teachers can read schedules of their class but not edit them', async () => {
    const { q3, admin, lan, lanUser } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
    const created = await api()
      .post(`/api/v1/classes/${klass.id}/schedules`)
      .set(bearer(admin.token))
      .send(schedule(lan.id));

    expect(
      (await api().get(`/api/v1/classes/${klass.id}/schedules`).set(bearer(lanUser.token))).status,
    ).toBe(200);
    const edit = await api()
      .patch(`/api/v1/schedules/${created.body.data.id}`)
      .set(bearer(lanUser.token))
      .send({ duration_min: 60 });
    expect(edit.status).toBe(403);
  });

  it('unknown schedule -> 404 SCHEDULE_NOT_FOUND', async () => {
    const { admin } = await setup();
    const res = await api()
      .delete(`/api/v1/schedules/${crypto.randomUUID()}`)
      .set(bearer(admin.token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('SCHEDULE_NOT_FOUND');
  });
});
