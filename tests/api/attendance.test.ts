import { performance } from 'node:perf_hooks';

import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { attendanceRecords, auditLogs, sessions } from '../../src/db/schema';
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

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000);

// Class with a running session (started 10 minutes ago) and `size` enrolled students
async function setup(size = 3) {
  const q3 = await createBranch('Cơ sở Q.3');
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const lanUser = await createUser({ role: 'teacher' });
  const lan = await createTeacher('Cô Lan', { userId: lanUser.id });
  const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
  const enrolled = [];
  for (let i = 1; i <= size; i++) {
    enrolled.push(
      await createEnrolledStudent(q3.id, klass.id, `Học viên ${String(i).padStart(2, '0')}`),
    );
  }
  const session = await createSession(klass.id, lan.id, minutesFromNow(-10));
  return { q3, staff, lanUser, lan, klass, enrolled, session };
}

const attendanceUrl = (sessionId: string) => `/api/v1/sessions/${sessionId}/attendance`;

describe('GET /sessions/:id/attendance', () => {
  it('lists the roster with everyone present by default, without paused students', async () => {
    const { q3, lanUser, klass, enrolled, session } = await setup(2);
    await createEnrolledStudent(q3.id, klass.id, 'Bảo lưu', 'paused');

    const res = await api().get(attendanceUrl(session.id)).set(bearer(lanUser.token));
    expect(res.status).toBe(200);
    expect(res.body.data.taken).toBe(false);
    expect(res.body.data.session.attendance_open).toBe(true);
    expect(res.body.data.records).toMatchObject([
      {
        id: null,
        enrollment_id: enrolled[0]!.enrollment.id,
        student: { full_name: 'Học viên 01' },
        status: 'present',
        absence_excused: null,
        context: { attendance_rate: null, absences_this_month: 0 },
      },
      { student: { full_name: 'Học viên 02' }, status: 'present' },
    ]);
  });
});

describe('PUT /sessions/:id/attendance', () => {
  it('saves the whole class; absent without excused/unexcused is rejected', async () => {
    const { lanUser, enrolled, session } = await setup(3);
    const [a, b] = enrolled;

    const missing = await api()
      .put(attendanceUrl(session.id))
      .set(bearer(lanUser.token))
      .send({ records: [{ enrollment_id: b!.enrollment.id, status: 'absent' }] });
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({
      code: 'ATTENDANCE_EXCUSE_REQUIRED',
      field: 'records.0.absence_excused',
    });
    expect(await db.select().from(attendanceRecords)).toHaveLength(0);

    const res = await api()
      .put(attendanceUrl(session.id))
      .set(bearer(lanUser.token))
      .send({
        records: [
          {
            enrollment_id: a!.enrollment.id,
            status: 'late',
            absence_excused: true,
            note: 'Trễ 10 phút',
          },
          { enrollment_id: b!.enrollment.id, status: 'absent', absence_excused: false },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.data.taken).toBe(true);
    expect(res.body.data.session.display_status).toBe('attended');
    expect(
      res.body.data.records.map((r: { status: string; absence_excused: boolean | null }) => [
        r.status,
        r.absence_excused,
      ]),
    ).toEqual([
      ['late', null],
      ['absent', false],
      // not sent -> present
      ['present', null],
    ]);
    // the rate now counts this session: late counts as present
    expect(res.body.data.records[0].context).toEqual({
      attendance_rate: 100,
      absences_this_month: 0,
    });
    expect(res.body.data.records[1].context).toEqual({
      attendance_rate: 0,
      absences_this_month: 1,
    });

    const [row] = await db.select().from(sessions).where(eq(sessions.id, session.id));
    expect(row!.attendanceTakenBy).toBe(lanUser.id);
  });

  it('opens only 15 minutes before the start (409 ATTENDANCE_NOT_OPEN)', async () => {
    const { lan, lanUser, klass } = await setup(1);
    const later = await createSession(klass.id, lan.id, minutesFromNow(60));
    const res = await api()
      .put(attendanceUrl(later.id))
      .set(bearer(lanUser.token))
      .send({ records: [] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ATTENDANCE_NOT_OPEN');
    expect(typeof res.body.error.opens_at).toBe('string');

    const soon = await createSession(klass.id, lan.id, minutesFromNow(10));
    expect(
      (await api().put(attendanceUrl(soon.id)).set(bearer(lanUser.token)).send({ records: [] }))
        .status,
    ).toBe(200);
  });

  it('saving twice with the same Idempotency-Key writes once', async () => {
    const { lanUser, enrolled, session } = await setup(2);
    const body = {
      records: [
        { enrollment_id: enrolled[0]!.enrollment.id, status: 'absent', absence_excused: true },
      ],
    };
    const save = () =>
      api()
        .put(attendanceUrl(session.id))
        .set(bearer(lanUser.token))
        .set('Idempotency-Key', 'att-1')
        .send(body);

    const first = await save();
    const second = await save();
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await db.select().from(attendanceRecords)).toHaveLength(2);
    const edits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, 'attendance.update'));
    expect(edits).toHaveLength(0);
  });

  it('a substitute teacher can take attendance; other teachers cannot see the session', async () => {
    const { klass, enrolled } = await setup(1);
    const subUser = await createUser({ role: 'teacher' });
    const sub = await createTeacher('Thầy Nam', { userId: subUser.id });
    const otherUser = await createUser({ role: 'teacher' });
    await createTeacher('Cô Hà', { userId: otherUser.id });
    const covered = await createSession(klass.id, sub.id, minutesFromNow(-5));

    const res = await api()
      .put(attendanceUrl(covered.id))
      .set(bearer(subUser.token))
      .send({ records: [{ enrollment_id: enrolled[0]!.enrollment.id, status: 'present' }] });
    expect(res.status).toBe(200);

    const hidden = await api().get(attendanceUrl(covered.id)).set(bearer(otherUser.token));
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('SESSION_NOT_FOUND');
  });

  it('teacher edits are limited to 24 hours after saving (409 ATTENDANCE_EDIT_EXPIRED); staff can still edit', async () => {
    const { staff, lanUser, enrolled, session } = await setup(1);
    const body = { records: [{ enrollment_id: enrolled[0]!.enrollment.id, status: 'present' }] };
    await api().put(attendanceUrl(session.id)).set(bearer(lanUser.token)).send(body);
    await db
      .update(sessions)
      .set({ attendanceTakenAt: new Date(Date.now() - 25 * 3600_000) })
      .where(eq(sessions.id, session.id));

    const late = await api().put(attendanceUrl(session.id)).set(bearer(lanUser.token)).send(body);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('ATTENDANCE_EDIT_EXPIRED');

    const [record] = await db.select().from(attendanceRecords);
    const patch = await api()
      .patch(`/api/v1/attendance-records/${record!.id}`)
      .set(bearer(lanUser.token))
      .send({ status: 'late' });
    expect(patch.status).toBe(409);
    expect(patch.body.error.code).toBe('ATTENDANCE_EDIT_EXPIRED');

    expect(
      (await api().put(attendanceUrl(session.id)).set(bearer(staff.token)).send(body)).status,
    ).toBe(200);
  });

  it('cancelled session -> 409 SESSION_CANCELLED; unknown student -> 422 ENROLLMENT_NOT_IN_SESSION', async () => {
    const { staff, lan, klass, session } = await setup(1);
    const res = await api()
      .put(attendanceUrl(session.id))
      .set(bearer(staff.token))
      .send({ records: [{ enrollment_id: crypto.randomUUID(), status: 'present' }] });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'ENROLLMENT_NOT_IN_SESSION',
      field: 'records.0.enrollment_id',
    });

    const cancelled = await createSession(klass.id, lan.id, minutesFromNow(-5), {
      status: 'cancelled',
      cancelReason: 'x',
    });
    const c = await api()
      .put(attendanceUrl(cancelled.id))
      .set(bearer(staff.token))
      .send({ records: [] });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('SESSION_CANCELLED');
  });

  it('saves a class of 20 students in one request, fast enough for a phone', async () => {
    const { lanUser, enrolled, session } = await setup(20);
    const records = enrolled.map((e, i) => ({
      enrollment_id: e.enrollment.id,
      status: i % 5 === 0 ? 'absent' : 'present',
      absence_excused: i % 5 === 0 ? i % 2 === 0 : null,
    }));
    const started = performance.now();
    const res = await api()
      .put(attendanceUrl(session.id))
      .set(bearer(lanUser.token))
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ records });
    const elapsed = performance.now() - started;
    expect(res.status).toBe(200);
    expect(res.body.data.records).toHaveLength(20);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('PATCH /attendance-records/:id', () => {
  it('edits one row after saving and writes the audit log', async () => {
    const { staff, lanUser, enrolled, session } = await setup(1);
    await api()
      .put(attendanceUrl(session.id))
      .set(bearer(lanUser.token))
      .send({ records: [{ enrollment_id: enrolled[0]!.enrollment.id, status: 'present' }] });
    const [record] = await db.select().from(attendanceRecords);

    const noExcuse = await api()
      .patch(`/api/v1/attendance-records/${record!.id}`)
      .set(bearer(staff.token))
      .send({ status: 'absent' });
    expect(noExcuse.status).toBe(422);
    expect(noExcuse.body.error.code).toBe('ATTENDANCE_EXCUSE_REQUIRED');

    const res = await api()
      .patch(`/api/v1/attendance-records/${record!.id}`)
      .set(bearer(staff.token))
      .send({ status: 'absent', absence_excused: true, note: 'Ốm' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'absent', absence_excused: true, note: 'Ốm' });

    const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, record!.id));
    expect(logs).toMatchObject([
      {
        actorId: staff.id,
        action: 'attendance.update',
        oldValue: { status: 'present', absence_excused: null },
        newValue: { status: 'absent', absence_excused: true },
      },
    ]);
  });

  it('unknown record -> 404 ATTENDANCE_RECORD_NOT_FOUND', async () => {
    const { staff } = await setup(0);
    const res = await api()
      .patch(`/api/v1/attendance-records/${crypto.randomUUID()}`)
      .set(bearer(staff.token))
      .send({ note: 'x' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ATTENDANCE_RECORD_NOT_FOUND');
  });
});

describe('attendance reports', () => {
  async function twoSessions() {
    const ctx = await setup(2);
    const [a, b] = ctx.enrolled;
    const second = await createSession(ctx.klass.id, ctx.lan.id, minutesFromNow(-120));
    const save = (sessionId: string, records: object[]) =>
      api().put(attendanceUrl(sessionId)).set(bearer(ctx.staff.token)).send({ records });
    await save(ctx.session.id, [
      { enrollment_id: a!.enrollment.id, status: 'present' },
      { enrollment_id: b!.enrollment.id, status: 'absent', absence_excused: true },
    ]);
    await save(second.id, [
      { enrollment_id: a!.enrollment.id, status: 'late' },
      { enrollment_id: b!.enrollment.id, status: 'absent', absence_excused: false },
    ]);
    return ctx;
  }

  it('GET /classes/:id/attendance-summary: rate = (present + late) / attended sessions', async () => {
    const { lanUser, klass } = await twoSessions();
    const res = await api()
      .get(`/api/v1/classes/${klass.id}/attendance-summary`)
      .set(bearer(lanUser.token));
    expect(res.status).toBe(200);
    expect(res.body.data.sessions_held).toBe(2);
    expect(res.body.data.students).toMatchObject([
      {
        student: { full_name: 'Học viên 01' },
        sessions_taken: 2,
        present_count: 1,
        late_count: 1,
        absent_excused: 0,
        absent_unexcused: 0,
        attendance_rate: 100,
      },
      {
        student: { full_name: 'Học viên 02' },
        sessions_taken: 2,
        absent_excused: 1,
        absent_unexcused: 1,
        attendance_rate: 0,
      },
    ]);
  });

  it('GET /students/:id/attendance: summary per class and paginated history', async () => {
    const { staff, enrolled, klass } = await twoSessions();
    const res = await api()
      .get(`/api/v1/students/${enrolled[1]!.student.id}/attendance?page_size=1`)
      .set(bearer(staff.token));
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject([
      { class_id: klass.id, class_name: 'Toán 9A', sessions_taken: 2, attendance_rate: 0 },
    ]);
    expect(res.body.data.records).toHaveLength(1);
    expect(res.body.data.records[0]).toMatchObject({
      status: 'absent',
      absence_excused: true,
      session: { class: { name: 'Toán 9A' } },
    });
    expect(res.body.meta).toEqual({ page: 1, page_size: 1, total: 2 });
  });
});
