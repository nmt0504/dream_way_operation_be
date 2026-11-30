import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { pool } from '../../src/db';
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
  vnDate,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

// Students with paid / owing / overdue invoices, a teacher of the class and a session today
async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const teacherUser = await createUser({ role: 'teacher' });
  const lan = await createTeacher('Cô Lan', { userId: teacherUser.id });
  const klass = await createClass(q3.id, 'Toán 9A', [lan.id]);
  const paid = await createEnrolledStudent(q3.id, klass.id, 'An Đã Đóng');
  const owing = await createEnrolledStudent(q3.id, klass.id, 'Bình Còn Nợ');
  const overdue = await createEnrolledStudent(q3.id, klass.id, 'Chi Quá Hạn');

  const invoice = async (studentId: string, dueOffset: number) => {
    const res = await api()
      .post('/api/v1/invoices')
      .set(bearer(staff.token))
      .send({
        student_id: studentId,
        class_id: klass.id,
        period_start: vnDate(-10),
        period_end: vnDate(20),
        due_date: vnDate(dueOffset),
        total_amount: 1_000_000,
      });
    return res.body.data.id as string;
  };
  const paidInvoice = await invoice(paid.student.id, 5);
  await api()
    .post(`/api/v1/invoices/${paidInvoice}/payments`)
    .set(bearer(staff.token))
    .send({ amount: 1_000_000, method: 'cash' });
  await invoice(owing.student.id, 5);
  await invoice(overdue.student.id, -1);

  const session = await createSession(klass.id, lan.id, new Date());
  return { staff, teacherUser, klass, paid, owing, overdue, session };
}

describe('GET /students?fee_status', () => {
  it('filters by fee status; owing,overdue is the "Còn nợ học phí" chip', async () => {
    const { staff, owing, overdue, paid } = await setup();
    const names = async (q: string) =>
      (await api().get(`/api/v1/students?fee_status=${q}`).set(bearer(staff.token))).body.data.map(
        (s: { id: string }) => s.id,
      );
    expect(await names('owing,overdue')).toEqual([owing.student.id, overdue.student.id]);
    expect(await names('overdue')).toEqual([overdue.student.id]);
    expect(await names('paid')).toEqual([paid.student.id]);

    const bad = await api().get('/api/v1/students?fee_status=late').set(bearer(staff.token));
    expect(bad.status).toBe(400);
  });

  it('teachers cannot filter by fee status', async () => {
    const { teacherUser } = await setup();
    const res = await api().get('/api/v1/students?fee_status=owing').set(bearer(teacherUser.token));
    expect(res.status).toBe(403);
  });
});

describe('fee status on student profile and attendance', () => {
  it('staff see it; teachers do not', async () => {
    const { staff, teacherUser, overdue, owing, paid, session } = await setup();

    const profile = await api()
      .get(`/api/v1/students/${overdue.student.id}`)
      .set(bearer(staff.token));
    expect(profile.body.data.fee).toMatchObject({
      status: 'overdue',
      outstanding: 1_000_000,
      paid_total: 0,
    });
    const teacherProfile = await api()
      .get(`/api/v1/students/${overdue.student.id}`)
      .set(bearer(teacherUser.token));
    expect(teacherProfile.status).toBe(200);
    expect(teacherProfile.body.data).not.toHaveProperty('fee');

    const url = `/api/v1/sessions/${session.id}/attendance`;
    const staffView = await api().get(url).set(bearer(staff.token));
    const byStudent = Object.fromEntries(
      staffView.body.data.records.map((r: { student: { id: string }; fee_status: string }) => [
        r.student.id,
        r.fee_status,
      ]),
    );
    expect(byStudent).toEqual({
      [paid.student.id]: 'paid',
      [owing.student.id]: 'owing',
      [overdue.student.id]: 'overdue',
    });

    const teacherView = await api().get(url).set(bearer(teacherUser.token));
    expect(teacherView.status).toBe(200);
    for (const r of teacherView.body.data.records) expect(r).not.toHaveProperty('fee_status');
  });
});
