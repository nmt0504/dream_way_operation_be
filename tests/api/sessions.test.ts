import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { sessions } from '../../src/db/schema';
import { generateSessions } from '../../src/modules/sessions/sessions.generator';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createRoom,
  createSession,
  createTeacher,
  createUser,
  resetDb,
  vnDate,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

const at = (date: string, time: string) => new Date(`${date}T${time}:00+07:00`);

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const q7 = await createBranch('Cơ sở Q.7');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const lanUser = await createUser({ role: 'teacher' });
  const namUser = await createUser({ role: 'teacher' });
  const lan = await createTeacher('Cô Lan', { userId: lanUser.id });
  const nam = await createTeacher('Thầy Nam', { userId: namUser.id });
  const room = await createRoom(q3.id, 'P.101');
  const toan = await createClass(q3.id, 'Toán 9A', [lan.id]);
  const ly = await createClass(q3.id, 'Lý 8', [nam.id]);
  const anh = await createClass(q7.id, 'Anh 7');
  return { q3, q7, admin, staff, lanUser, namUser, lan, nam, room, toan, ly, anh };
}

const names = (body: { data: { class: { name: string } }[] }) => body.data.map((s) => s.class.name);

describe('GET /sessions', () => {
  it('lists a date range with display fields; staff only sees their branch', async () => {
    const { admin, staff, lan, room, toan, anh } = await setup();
    const d = vnDate(3);
    await createSession(toan.id, lan.id, at(d, '08:00'), { roomId: room.id });
    await createSession(anh.id, lan.id, at(d, '10:00'));

    const res = await api().get(`/api/v1/sessions?from=${d}&to=${d}`).set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['Toán 9A', 'Anh 7']);
    expect(res.body.data[0]).toMatchObject({
      class: { id: toan.id, name: 'Toán 9A' },
      teacher: { id: lan.id, full_name: 'Cô Lan' },
      room: { id: room.id, name: 'P.101' },
      local_date: d,
      duration_min: 90,
      status: 'scheduled',
      display_status: 'not_attended',
      needs_attendance: false,
      attendance_open: false,
    });

    const scoped = await api().get(`/api/v1/sessions?from=${d}&to=${d}`).set(bearer(staff.token));
    expect(names(scoped.body)).toEqual(['Toán 9A']);
  });

  it('teacher sees sessions of their classes and sessions they teach as a substitute (GV**)', async () => {
    const { namUser, lan, nam, toan, ly } = await setup();
    const d = vnDate(2);
    await createSession(toan.id, lan.id, at(d, '08:00'));
    await createSession(toan.id, nam.id, at(d, '14:00'));
    await createSession(ly.id, nam.id, at(d, '18:00'));

    const res = await api().get(`/api/v1/sessions?from=${d}&to=${d}`).set(bearer(namUser.token));
    expect(
      res.body.data.map((s: { class: { name: string }; teacher: { id: string } }) => s.class.name),
    ).toEqual(['Toán 9A', 'Lý 8']);
  });

  it('filters by class, teacher and room; range is limited to 62 days', async () => {
    const { admin, lan, nam, room, toan, ly } = await setup();
    const d = vnDate(1);
    await createSession(toan.id, lan.id, at(d, '08:00'), { roomId: room.id });
    await createSession(ly.id, nam.id, at(d, '10:00'));
    const q = (extra: string) =>
      api().get(`/api/v1/sessions?from=${d}&to=${d}&${extra}`).set(bearer(admin.token));

    expect(names((await q(`class_id=${ly.id}`)).body)).toEqual(['Lý 8']);
    expect(names((await q(`teacher_id=${lan.id}`)).body)).toEqual(['Toán 9A']);
    expect(names((await q(`room_id=${room.id}`)).body)).toEqual(['Toán 9A']);

    const tooLong = await api()
      .get(`/api/v1/sessions?from=${vnDate(0)}&to=${vnDate(62)}`)
      .set(bearer(admin.token));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.field).toBe('to');
  });

  it('GET /sessions/today only returns today', async () => {
    const { admin, lan, toan } = await setup();
    await createSession(toan.id, lan.id, at(vnDate(0), '23:00'));
    await createSession(toan.id, lan.id, at(vnDate(1), '08:00'));
    const res = await api().get('/api/v1/sessions/today').set(bearer(admin.token));
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].local_date).toBe(vnDate(0));
  });
});

describe('POST /sessions (makeup / one-off)', () => {
  it('saves a makeup session that clashes on room and teacher, with warnings', async () => {
    const { staff, nam, room, toan, ly } = await setup();
    const d = vnDate(5);
    await createSession(ly.id, nam.id, at(d, '08:00'), { roomId: room.id });

    const res = await api()
      .post('/api/v1/sessions')
      .set(bearer(staff.token))
      .send({
        class_id: toan.id,
        kind: 'makeup',
        starts_at: `${d}T08:30:00+07:00`,
        duration_min: 60,
        room_id: room.id,
        teacher_id: nam.id,
      });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'makeup', is_manual: true, schedule_id: null });
    expect(res.body.warnings.map((w: { code: string }) => w.code)).toEqual([
      'ROOM_CONFLICT',
      'TEACHER_CONFLICT',
    ]);
    expect(res.body.warnings[0].message).toBe(
      `Trùng phòng P.101 với Lý 8 08:00–09:30 ${d.slice(8, 10)}/${d.slice(5, 7)}`,
    );
  });

  it('POST /sessions/check-conflicts reports clashes without saving', async () => {
    const { staff, nam, room, ly } = await setup();
    const d = vnDate(5);
    const existing = await createSession(ly.id, nam.id, at(d, '08:00'), { roomId: room.id });
    const body = {
      starts_at: `${d}T09:00:00+07:00`,
      duration_min: 60,
      room_id: room.id,
      teacher_id: nam.id,
    };

    const res = await api()
      .post('/api/v1/sessions/check-conflicts')
      .set(bearer(staff.token))
      .send(body);
    expect(res.body.data.conflicts).toHaveLength(2);

    const self = await api()
      .post('/api/v1/sessions/check-conflicts')
      .set(bearer(staff.token))
      .send({ ...body, exclude_session_id: existing.id });
    expect(self.body.data.conflicts).toEqual([]);

    const later = await api()
      .post('/api/v1/sessions/check-conflicts')
      .set(bearer(staff.token))
      .send({ ...body, starts_at: `${d}T09:30:00+07:00` });
    expect(later.body.data.conflicts).toEqual([]);
  });

  it('room of another branch -> 409 ROOM_NOT_IN_BRANCH; closed class -> 409 CLASS_CLOSED', async () => {
    const { q7, admin, lan, toan } = await setup();
    const otherRoom = await createRoom(q7.id, 'P.701');
    const body = {
      class_id: toan.id,
      kind: 'extra',
      starts_at: `${vnDate(4)}T08:00:00+07:00`,
      duration_min: 90,
      teacher_id: lan.id,
    };
    const wrongRoom = await api()
      .post('/api/v1/sessions')
      .set(bearer(admin.token))
      .send({ ...body, room_id: otherRoom.id });
    expect(wrongRoom.status).toBe(409);
    expect(wrongRoom.body.error.code).toBe('ROOM_NOT_IN_BRANCH');

    await api()
      .patch(`/api/v1/classes/${toan.id}`)
      .set(bearer(admin.token))
      .send({ status: 'closed' });
    const closed = await api().post('/api/v1/sessions').set(bearer(admin.token)).send(body);
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('CLASS_CLOSED');
  });

  it('teachers cannot add sessions', async () => {
    const { lanUser, lan, toan } = await setup();
    const res = await api()
      .post('/api/v1/sessions')
      .set(bearer(lanUser.token))
      .send({
        class_id: toan.id,
        kind: 'extra',
        starts_at: `${vnDate(4)}T08:00:00+07:00`,
        duration_min: 90,
        teacher_id: lan.id,
      });
    expect(res.status).toBe(403);
  });
});

describe('PATCH /sessions/:id', () => {
  it('assigns a substitute teacher and marks the session as manual', async () => {
    const { staff, lan, nam, toan } = await setup();
    const s = await createSession(toan.id, lan.id, at(vnDate(3), '08:00'));
    const res = await api()
      .patch(`/api/v1/sessions/${s.id}`)
      .set(bearer(staff.token))
      .send({ teacher_id: nam.id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ teacher: { id: nam.id }, is_manual: true });
    expect(res.body.warnings).toEqual([]);
  });

  it('cancelled session cannot be edited (409 SESSION_CANCELLED); unknown -> 404 SESSION_NOT_FOUND', async () => {
    const { staff, lan, toan } = await setup();
    const s = await createSession(toan.id, lan.id, at(vnDate(3), '08:00'), {
      status: 'cancelled',
      cancelReason: 'x',
    });
    const res = await api()
      .patch(`/api/v1/sessions/${s.id}`)
      .set(bearer(staff.token))
      .send({ duration_min: 60 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SESSION_CANCELLED');

    const missing = await api()
      .patch(`/api/v1/sessions/${crypto.randomUUID()}`)
      .set(bearer(staff.token))
      .send({ duration_min: 60 });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('SESSION_NOT_FOUND');
  });
});

describe('cancel', () => {
  it('requires a reason; attended sessions cannot be cancelled', async () => {
    const { staff, lan, toan } = await setup();
    const s = await createSession(toan.id, lan.id, at(vnDate(3), '08:00'));
    const noReason = await api()
      .post(`/api/v1/sessions/${s.id}/cancel`)
      .set(bearer(staff.token))
      .send({});
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.field).toBe('reason');

    const ok = await api()
      .post(`/api/v1/sessions/${s.id}/cancel`)
      .set(bearer(staff.token))
      .send({ reason: 'Giáo viên ốm' });
    expect(ok.body.data).toMatchObject({
      status: 'cancelled',
      cancel_reason: 'Giáo viên ốm',
      display_status: 'cancelled',
    });

    const attended = await createSession(toan.id, lan.id, at(vnDate(-1), '08:00'), {
      attendanceTakenAt: new Date(),
    });
    const res = await api()
      .post(`/api/v1/sessions/${attended.id}/cancel`)
      .set(bearer(staff.token))
      .send({ reason: 'x' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SESSION_ATTENDED');
  });

  it('bulk-cancel: Tết for a whole branch in one call, also beyond the 4-week window', async () => {
    const { q3, staff, lan, toan, ly } = await setup();
    // weekly schedules so sessions exist beyond the generated window once the range is reached
    for (const cls of [toan, ly]) {
      await db.execute(
        sql`insert into core.class_schedules (class_id, weekday, start_time, duration_min, teacher_id, valid_from)
            select ${cls.id}::uuid, d, '18:00', 90, ct.teacher_id, current_date
              from generate_series(1, 7) d, core.class_teachers ct where ct.class_id = ${cls.id}::uuid`,
      );
    }
    await generateSessions(db);
    await createSession(toan.id, lan.id, at(vnDate(30), '08:00'), {
      attendanceTakenAt: new Date(),
    });

    const res = await api()
      .post('/api/v1/sessions/bulk-cancel')
      .set(bearer(staff.token))
      .send({ from: vnDate(30), to: vnDate(36), branch_id: q3.id, reason: 'Nghỉ Tết' });
    expect(res.status).toBe(200);
    // 7 days x 2 classes; the attended one is skipped
    expect(res.body.data).toEqual({ cancelled: 14, skipped_attended: 1 });

    await generateSessions(db, { until: vnDate(40) });
    const live = await db.select().from(sessions).where(eq(sessions.status, 'scheduled'));
    expect(
      live.filter(
        (s) => s.occurrenceDate && s.occurrenceDate >= vnDate(30) && s.occurrenceDate <= vnDate(36),
      ),
    ).toHaveLength(0);
  });

  it('bulk-cancel by class list; another branch -> 403', async () => {
    const { q7, staff, lan, toan, ly } = await setup();
    const d = vnDate(2);
    await createSession(toan.id, lan.id, at(d, '08:00'));
    await createSession(ly.id, lan.id, at(d, '10:00'));

    const res = await api()
      .post('/api/v1/sessions/bulk-cancel')
      .set(bearer(staff.token))
      .send({ from: d, to: d, class_ids: [toan.id], reason: 'Thi học kỳ' });
    expect(res.body.data).toEqual({ cancelled: 1, skipped_attended: 0 });

    const other = await api()
      .post('/api/v1/sessions/bulk-cancel')
      .set(bearer(staff.token))
      .send({ from: d, to: d, branch_id: q7.id, reason: 'x' });
    expect(other.status).toBe(403);
  });
});
