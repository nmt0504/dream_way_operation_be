import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { attendanceRecords, teacherRates } from '../../src/db/schema';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createEnrolledStudent,
  createSession,
  createTeacher,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

// [ĐC-8] Once March 2026 is approved, every write that would change its payroll is blocked
async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const ha = await createTeacher('Trần Thu Hà');
  await db
    .insert(teacherRates)
    .values({ teacherId: ha.id, rateType: 'hour', rate: 300_000, effectiveFrom: '2026-01-01' });
  const klass = await createClass(q3.id, 'Toán 9A', [ha.id]);
  const { enrollment } = await createEnrolledStudent(q3.id, klass.id, 'Nguyễn Minh Anh');

  const attended = await createSession(klass.id, ha.id, new Date('2026-03-02T08:00:00+07:00'));
  const unattended = await createSession(klass.id, ha.id, new Date('2026-03-09T08:00:00+07:00'));
  const april = await createSession(klass.id, ha.id, new Date('2026-04-06T08:00:00+07:00'));

  const saved = await api()
    .put(`/api/v1/sessions/${attended.id}/attendance`)
    .set(bearer(staff.token))
    .send({ records: [{ enrollment_id: enrollment.id, status: 'present' }] });
  expect(saved.status).toBe(200);
  const [record] = await db
    .select()
    .from(attendanceRecords)
    .where(eq(attendanceRecords.sessionId, attended.id));

  const approved = await api()
    .post('/api/v1/payroll/periods/2026-03/approve')
    .set(bearer(admin.token));
  expect(approved.status).toBe(200);

  return { q3, admin, staff, ha, klass, enrollment, attended, unattended, april, record: record! };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

const expectLocked = (res: { status: number; body: { error: { code: string } } }) => {
  expect(res.status).toBe(409);
  expect(res.body.error).toMatchObject({ code: 'PAYROLL_LOCKED', month: '2026-03' });
};

describe('PAYROLL_LOCKED after approval', () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('blocks editing attendance of an approved session', async () => {
    expectLocked(
      await api()
        .put(`/api/v1/sessions/${ctx.attended.id}/attendance`)
        .set(bearer(ctx.staff.token))
        .send({ records: [{ enrollment_id: ctx.enrollment.id, status: 'late' }] }),
    );
    expectLocked(
      await api()
        .patch(`/api/v1/attendance-records/${ctx.record.id}`)
        .set(bearer(ctx.staff.token))
        .send({ status: 'late' }),
    );
  });

  it('blocks first-time attendance on a session of the approved month', async () => {
    expectLocked(
      await api()
        .put(`/api/v1/sessions/${ctx.unattended.id}/attendance`)
        .set(bearer(ctx.staff.token))
        .send({ records: [] }),
    );
  });

  it('blocks adding a session in the approved month', async () => {
    expectLocked(
      await api().post('/api/v1/sessions').set(bearer(ctx.staff.token)).send({
        class_id: ctx.klass.id,
        kind: 'makeup',
        starts_at: '2026-03-20T10:00:00+07:00',
        duration_min: 90,
        teacher_id: ctx.ha.id,
      }),
    );
  });

  it('blocks rescheduling, substituting or moving a session into the approved month', async () => {
    expectLocked(
      await api()
        .patch(`/api/v1/sessions/${ctx.unattended.id}`)
        .set(bearer(ctx.staff.token))
        .send({ starts_at: '2026-03-10T08:00:00+07:00' }),
    );
    expectLocked(
      await api()
        .patch(`/api/v1/sessions/${ctx.unattended.id}`)
        .set(bearer(ctx.staff.token))
        .send({ duration_min: 120 }),
    );
    expectLocked(
      await api()
        .patch(`/api/v1/sessions/${ctx.april.id}`)
        .set(bearer(ctx.staff.token))
        .send({ starts_at: '2026-03-30T08:00:00+07:00' }),
    );
  });

  it('blocks cancelling one session or bulk-cancelling a range touching the month', async () => {
    expectLocked(
      await api()
        .post(`/api/v1/sessions/${ctx.unattended.id}/cancel`)
        .set(bearer(ctx.staff.token))
        .send({ reason: 'Giáo viên ốm' }),
    );
    expectLocked(
      await api()
        .post('/api/v1/sessions/bulk-cancel')
        .set(bearer(ctx.staff.token))
        .send({
          from: '2026-03-28',
          to: '2026-04-05',
          class_ids: [ctx.klass.id],
          reason: 'Nghỉ lễ',
        }),
    );
  });

  it('blocks a teacher rate effective inside the approved month', async () => {
    expectLocked(
      await api()
        .post(`/api/v1/teachers/${ctx.ha.id}/rates`)
        .set(bearer(ctx.admin.token))
        .send({ rate_type: 'hour', rate: 350_000, effective_from: '2026-03-15' }),
    );
    const april = await api()
      .post(`/api/v1/teachers/${ctx.ha.id}/rates`)
      .set(bearer(ctx.admin.token))
      .send({ rate_type: 'hour', rate: 350_000, effective_from: '2026-04-01' });
    expect(april.status).toBe(201);
  });

  it('leaves other months editable', async () => {
    const res = await api()
      .patch(`/api/v1/sessions/${ctx.april.id}`)
      .set(bearer(ctx.staff.token))
      .send({ duration_min: 120 });
    expect(res.status).toBe(200);
  });

  it('unlocks everything again after reopening', async () => {
    const reopen = await api()
      .post('/api/v1/payroll/periods/2026-03/reopen')
      .set(bearer(ctx.admin.token))
      .send({ reason: 'Sửa điểm danh' });
    expect(reopen.status).toBe(200);

    const edit = await api()
      .patch(`/api/v1/attendance-records/${ctx.record.id}`)
      .set(bearer(ctx.staff.token))
      .send({ status: 'late' });
    expect(edit.status).toBe(200);
    const cancel = await api()
      .post(`/api/v1/sessions/${ctx.unattended.id}/cancel`)
      .set(bearer(ctx.staff.token))
      .send({ reason: 'Giáo viên ốm' });
    expect(cancel.status).toBe(200);
  });
});
