import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { sessions } from '../../src/db/schema';
import { runGenerateSessions } from '../../src/jobs/generate-sessions';
import { generateSessions } from '../../src/modules/sessions/sessions.generator';
import {
  api,
  bearer,
  createBranch,
  createTeacher,
  createUser,
  isoWeekday,
  resetDb,
  vnDate,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

// Local "HH:MM" of every session of the class, ordered by time
async function sessionTimes(classId: string) {
  const rows = await db
    .select({
      time: sql<string>`to_char(${sessions.startsAt} at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI')`,
      date: sql<string>`to_char(${sessions.startsAt} at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')`,
      isManual: sessions.isManual,
      status: sessions.status,
      id: sessions.id,
    })
    .from(sessions)
    .where(eq(sessions.classId, classId))
    .orderBy(asc(sessions.startsAt));
  return rows;
}

// A class with one weekly schedule on tomorrow's weekday at 18:00 → exactly 4 sessions in 28 days
async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const admin = await createUser();
  const teacher = await createTeacher();
  const res = await api()
    .post('/api/v1/classes')
    .set(bearer(admin.token))
    .send({
      branch_id: q3.id,
      name: 'Toán 9A',
      fee_amount: 0,
      teacher_ids: [teacher.id],
      schedules: [
        {
          weekday: isoWeekday(vnDate(1)),
          start_time: '18:00',
          duration_min: 90,
          teacher_id: teacher.id,
        },
      ],
    });
  const classId: string = res.body.data.id;
  const schedules = await api()
    .get(`/api/v1/classes/${classId}/schedules`)
    .set(bearer(admin.token));
  return { q3, admin, teacher, classId, scheduleId: schedules.body.data[0].id as string };
}

describe('generate-sessions', () => {
  it('creating a class generates the next 4 weeks; running the job twice adds nothing', async () => {
    const { classId } = await setup();
    const generated = await sessionTimes(classId);
    expect(generated.map((s) => s.date)).toEqual([vnDate(1), vnDate(8), vnDate(15), vnDate(22)]);
    expect(generated.every((s) => s.time === '18:00')).toBe(true);

    expect(await runGenerateSessions()).toBe(0);
    expect(await runGenerateSessions()).toBe(0);
    expect(await sessionTimes(classId)).toHaveLength(4);
  });

  it('a session moved to another day or cancelled is not generated again', async () => {
    const { admin, classId } = await setup();
    const [first, second] = await sessionTimes(classId);

    await api()
      .patch(`/api/v1/sessions/${first!.id}`)
      .set(bearer(admin.token))
      .send({ starts_at: `${vnDate(2)}T19:00:00+07:00` });
    await api()
      .post(`/api/v1/sessions/${second!.id}/cancel`)
      .set(bearer(admin.token))
      .send({ reason: 'Giáo viên ốm' });

    await generateSessions(db);
    expect(await sessionTimes(classId)).toHaveLength(4);
  });
});

describe('editing the fixed schedule [ĐC-1]', () => {
  it('future sessions follow the new time; a session edited by hand is kept with a warning', async () => {
    const { admin, classId, scheduleId } = await setup();
    const [manual] = await sessionTimes(classId);
    await api()
      .patch(`/api/v1/sessions/${manual!.id}`)
      .set(bearer(admin.token))
      .send({ duration_min: 120 });

    const res = await api()
      .patch(`/api/v1/schedules/${scheduleId}`)
      .set(bearer(admin.token))
      .send({ start_time: '19:30' });
    expect(res.status).toBe(200);
    expect(res.body.data.start_time).toBe('19:30');
    expect(res.body.warnings).toMatchObject([{ code: 'SESSION_KEPT', session_id: manual!.id }]);

    const after = await sessionTimes(classId);
    expect(after.map((s) => [s.time, s.isManual])).toEqual([
      ['18:00', true],
      ['19:30', false],
      ['19:30', false],
      ['19:30', false],
    ]);
  });

  it('ending a schedule removes its future generated sessions, keeps the ones edited by hand', async () => {
    const { admin, classId, scheduleId } = await setup();
    const [manual] = await sessionTimes(classId);
    await api()
      .patch(`/api/v1/sessions/${manual!.id}`)
      .set(bearer(admin.token))
      .send({ duration_min: 60 });

    const res = await api().delete(`/api/v1/schedules/${scheduleId}`).set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.warnings).toHaveLength(1);
    expect((await sessionTimes(classId)).map((s) => s.id)).toEqual([manual!.id]);
  });

  it('closing a class removes future generated sessions; reopening generates them again', async () => {
    const { admin, classId } = await setup();
    const closed = await api()
      .patch(`/api/v1/classes/${classId}`)
      .set(bearer(admin.token))
      .send({ status: 'closed' });
    expect(closed.body.warnings).toEqual([]);
    expect(await sessionTimes(classId)).toHaveLength(0);

    await generateSessions(db);
    expect(await sessionTimes(classId)).toHaveLength(0);

    await api()
      .patch(`/api/v1/classes/${classId}`)
      .set(bearer(admin.token))
      .send({ status: 'open' });
    expect(await sessionTimes(classId)).toHaveLength(4);
  });
});
