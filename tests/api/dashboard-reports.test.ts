import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { attendanceRecords, invoices, payments, teacherRates } from '../../src/db/schema';
import { todayVN } from '../../src/lib/dates';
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

const thisMonth = () => todayVN().slice(0, 7);
function prevMonth() {
  const [y, m] = thisMonth().split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

let invoiceNo = 0;
async function addInvoice(
  student: { id: string },
  classId: string,
  month: string,
  total: number,
  dueDate: string,
  createdAt?: Date,
) {
  const [row] = await db
    .insert(invoices)
    .values({
      code: `HD-9999-${String(++invoiceNo).padStart(3, '0')}`,
      studentId: student.id,
      classId,
      periodStart: `${month}-01`,
      periodEnd: monthEnd(month),
      dueDate,
      totalAmount: total,
      source: 'manual',
      ...(createdAt && { createdAt }),
    })
    .returning();
  return row!;
}

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const q7 = await createBranch('Cơ sở Q.7');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const staffQ7 = await createUser({ role: 'staff', branchIds: [q7.id] });
  const teacherUser = await createUser({ role: 'teacher' });
  const ha = await createTeacher('Trần Thu Hà', { userId: teacherUser.id });
  const quan = await createTeacher('Lê Minh Quân');
  const toan = await createClass(q3.id, 'Toán 9A', [ha.id]);
  const ly = await createClass(q7.id, 'Vật lý 8A', [quan.id]);
  const a = await createEnrolledStudent(q3.id, toan.id, 'Nguyễn Minh Anh');
  const b = await createEnrolledStudent(q3.id, toan.id, 'Trần Gia Huy');
  const c = await createEnrolledStudent(q7.id, ly.id, 'Lê Bảo Ngọc');
  return { q3, q7, admin, staff, staffQ7, teacherUser, ha, quan, toan, ly, a, b, c };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

describe('GET /dashboard', () => {
  async function seed(ctx: Ctx) {
    await addInvoice(ctx.a.student, ctx.toan.id, thisMonth(), 1_000_000, vnDate(10));
    await addInvoice(ctx.b.student, ctx.toan.id, prevMonth(), 800_000, vnDate(-1));
    await addInvoice(ctx.c.student, ctx.ly.id, thisMonth(), 2_000_000, vnDate(10));
    // attendance this week: one present, one absent -> 50%
    const s = await createSession(ctx.toan.id, ctx.ha.id, new Date(`${todayVN()}T00:01:00+07:00`), {
      attendanceTakenAt: new Date(),
    });
    await db.insert(attendanceRecords).values([
      {
        sessionId: s.id,
        enrollmentId: ctx.a.enrollment.id,
        studentId: ctx.a.student.id,
        status: 'present',
      },
      {
        sessionId: s.id,
        enrollmentId: ctx.b.enrollment.id,
        studentId: ctx.b.student.id,
        status: 'absent',
        absenceExcused: true,
      },
    ]);
  }

  it('admin gets the four tiles including revenue', async () => {
    const ctx = await setup();
    await seed(ctx);
    const res = await api().get('/api/v1/dashboard').set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      revenue: { amount: 3_000_000, previous_month: 800_000, change_pct: 275 },
      debt: { amount: 3_800_000, students: 3, overdue_invoices: 1 },
      students: { active: 3, new_enrollments_this_month: 0 },
      attendance_this_week: { rate: 50, checkins: 2 },
    });
  });

  it('staff never receive revenue and only see their branches', async () => {
    const ctx = await setup();
    await seed(ctx);
    const res = await api().get('/api/v1/dashboard').set(bearer(ctx.staff.token));
    expect(res.status).toBe(200);
    expect(res.body.data).not.toHaveProperty('revenue');
    expect(JSON.stringify(res.body.data)).not.toMatch(/revenue|payroll/);
    expect(res.body.data.debt).toEqual({ amount: 1_800_000, students: 2, overdue_invoices: 1 });
    expect(res.body.data.students.active).toBe(2);
  });

  it('admin can narrow to one branch; staff cannot pick a branch not assigned', async () => {
    const ctx = await setup();
    await seed(ctx);
    const q7 = await api()
      .get(`/api/v1/dashboard?branch_id=${ctx.q7.id}`)
      .set(bearer(ctx.admin.token));
    expect(q7.body.data.revenue.amount).toBe(2_000_000);
    const denied = await api()
      .get(`/api/v1/dashboard?branch_id=${ctx.q7.id}`)
      .set(bearer(ctx.staff.token));
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('BRANCH_NOT_ASSIGNED');
  });

  it('teachers cannot see the overview', async () => {
    const ctx = await setup();
    const res = await api().get('/api/v1/dashboard').set(bearer(ctx.teacherUser.token));
    expect(res.status).toBe(403);
  });
});

describe('GET /dashboard/todo', () => {
  async function seed(ctx: Ctx) {
    await addInvoice(ctx.b.student, ctx.toan.id, prevMonth(), 800_000, vnDate(-1));
    // Hà missed attendance yesterday; Quân taught last month without a rate
    const missed = await createSession(
      ctx.toan.id,
      ctx.ha.id,
      new Date(`${vnDate(-1)}T08:00:00+07:00`),
    );
    await createSession(ctx.ly.id, ctx.quan.id, new Date(`${prevMonth()}-01T08:00:00+07:00`), {
      attendanceTakenAt: new Date(),
    });
    return { missed };
  }

  it('admin sees overdue invoices, unattended sessions, pending payroll and missing rates', async () => {
    const ctx = await setup();
    const { missed } = await seed(ctx);
    const res = await api().get('/api/v1/dashboard/todo').set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(4);
    expect(res.body.data.items).toEqual([
      { type: 'overdue_invoices', count: 1, amount: 800_000 },
      {
        type: 'unattended_sessions',
        count: 1,
        sessions: [
          expect.objectContaining({ id: missed.id, class: { id: ctx.toan.id, name: 'Toán 9A' } }),
        ],
      },
      { type: 'payroll_pending', count: 1, month: prevMonth(), amount: 0, teachers: 1 },
      {
        type: 'missing_rates',
        count: 1,
        teachers: [{ id: ctx.quan.id, full_name: 'Lê Minh Quân' }],
      },
    ]);
  });

  it('pending payroll disappears once the period is approved', async () => {
    const ctx = await setup();
    await seed(ctx);
    await db.insert(teacherRates).values({
      teacherId: ctx.quan.id,
      rateType: 'session',
      rate: 400_000,
      effectiveFrom: '2020-01-01',
    });
    await api().post(`/api/v1/payroll/periods/${prevMonth()}/approve`).set(bearer(ctx.admin.token));
    const res = await api().get('/api/v1/dashboard/todo').set(bearer(ctx.admin.token));
    const types = res.body.data.items.map((i: { type: string }) => i.type);
    expect(types).not.toContain('payroll_pending');
    expect(types).not.toContain('missing_rates');
  });

  it('staff get no payroll items and only their branches', async () => {
    const ctx = await setup();
    await seed(ctx);
    const q3 = await api().get('/api/v1/dashboard/todo').set(bearer(ctx.staff.token));
    expect(q3.body.data.items.map((i: { type: string }) => i.type)).toEqual([
      'overdue_invoices',
      'unattended_sessions',
    ]);
    const q7 = await api().get('/api/v1/dashboard/todo').set(bearer(ctx.staffQ7.token));
    expect(q7.body.data).toEqual({ total: 0, items: [] });
  });

  it('teachers only get their own unattended sessions (GV**)', async () => {
    const ctx = await setup();
    const { missed } = await seed(ctx);
    const res = await api().get('/api/v1/dashboard/todo').set(bearer(ctx.teacherUser.token));
    expect(res.status).toBe(200);
    expect(res.body.data.items).toEqual([
      expect.objectContaining({ type: 'unattended_sessions', count: 1 }),
    ]);
    expect(res.body.data.items[0].sessions[0].id).toBe(missed.id);
  });
});

describe('GET /reports/monthly', () => {
  // March 2026 in both branches, invoices created in March so they count in carried debt
  async function seed(ctx: Ctx) {
    const march = new Date('2026-03-01T03:00:00Z');
    const i1 = await addInvoice(
      ctx.a.student,
      ctx.toan.id,
      '2026-03',
      1_000_000,
      '2026-03-10',
      march,
    );
    await addInvoice(ctx.b.student, ctx.toan.id, '2026-03', 1_200_000, '2026-03-10', march);
    const i3 = await addInvoice(
      ctx.c.student,
      ctx.ly.id,
      '2026-03',
      2_000_000,
      '2026-03-10',
      march,
    );
    await db.insert(payments).values([
      {
        invoiceId: i1.id,
        amount: 1_000_000,
        method: 'cash',
        paidOn: '2026-03-05',
        receiptNo: 'PT-T-1',
      },
      {
        invoiceId: i3.id,
        amount: 500_000,
        method: 'transfer',
        paidOn: '2026-03-06',
        receiptNo: 'PT-T-2',
      },
    ]);
    await db.insert(teacherRates).values([
      { teacherId: ctx.ha.id, rateType: 'hour', rate: 300_000, effectiveFrom: '2026-01-01' },
      { teacherId: ctx.quan.id, rateType: 'session', rate: 450_000, effectiveFrom: '2026-01-01' },
    ]);
    const taken = { attendanceTakenAt: new Date('2026-03-31T00:00:00Z') };
    await createSession(ctx.toan.id, ctx.ha.id, new Date('2026-03-02T08:00:00+07:00'), taken);
    await createSession(ctx.ly.id, ctx.quan.id, new Date('2026-03-03T08:00:00+07:00'), taken);
  }

  const report = (ctx: Ctx, query: string) =>
    api().get(`/api/v1/reports/monthly?month=2026-03${query}`).set(bearer(ctx.admin.token));

  it('returns the six figures; payroll only counts once the period is approved', async () => {
    const ctx = await setup();
    await seed(ctx);
    const before = await report(ctx, '');
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({
      month: '2026-03',
      branch_id: null,
      revenue_recognized: 4_200_000,
      collected: 1_500_000,
      carried_debt: 2_700_000,
      payroll_total: 0,
    });

    await api().post('/api/v1/payroll/periods/2026-03/approve').set(bearer(ctx.admin.token));
    const after = await report(ctx, '');
    // Hà 1.5h * 300.000 + Quân 450.000
    expect(after.body.data.payroll_total).toBe(900_000);
  });

  it('per-branch reports add up to the whole-center report', async () => {
    const ctx = await setup();
    await seed(ctx);
    await api().post('/api/v1/payroll/periods/2026-03/approve').set(bearer(ctx.admin.token));
    const whole = (await report(ctx, '')).body.data;
    const q3 = (await report(ctx, `&branch_id=${ctx.q3.id}`)).body.data;
    const q7 = (await report(ctx, `&branch_id=${ctx.q7.id}`)).body.data;
    for (const key of ['revenue_recognized', 'collected', 'carried_debt', 'payroll_total']) {
      expect(q3[key] + q7[key]).toBe(whole[key]);
    }
    expect(q3).toMatchObject({
      branch_id: ctx.q3.id,
      revenue_recognized: 2_200_000,
      payroll_total: 450_000,
    });
  });

  it('requires a valid month and is admin only', async () => {
    const ctx = await setup();
    const bad = await api()
      .get('/api/v1/reports/monthly?month=2026-3')
      .set(bearer(ctx.admin.token));
    expect(bad.status).toBe(400);
    const staff = await api()
      .get('/api/v1/reports/monthly?month=2026-03')
      .set(bearer(ctx.staff.token));
    expect(staff.status).toBe(403);
  });
});

describe('GET /reports/monthly/classes', () => {
  it('lists enrolment, sessions held, attendance and revenue per class', async () => {
    const ctx = await setup();
    await addInvoice(ctx.a.student, ctx.toan.id, '2026-03', 1_000_000, '2026-03-10');
    const s = await createSession(ctx.toan.id, ctx.ha.id, new Date('2026-03-02T08:00:00+07:00'), {
      attendanceTakenAt: new Date('2026-03-02T02:00:00Z'),
    });
    await db.insert(attendanceRecords).values([
      {
        sessionId: s.id,
        enrollmentId: ctx.a.enrollment.id,
        studentId: ctx.a.student.id,
        status: 'present',
      },
      {
        sessionId: s.id,
        enrollmentId: ctx.b.enrollment.id,
        studentId: ctx.b.student.id,
        status: 'late',
      },
    ]);

    const res = await api()
      .get(`/api/v1/reports/monthly/classes?month=2026-03&branch_id=${ctx.q3.id}`)
      .set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      {
        class: { id: ctx.toan.id, name: 'Toán 9A', branch_id: ctx.q3.id },
        teachers: [{ id: ctx.ha.id, full_name: 'Trần Thu Hà', honorific: 'co' }],
        enrolled: 2,
        sessions_held: 1,
        attendance_rate: 100,
        revenue_recognized: 1_000_000,
      },
    ]);
    const staff = await api()
      .get('/api/v1/reports/monthly/classes?month=2026-03')
      .set(bearer(ctx.staff.token));
    expect(staff.status).toBe(403);
  });
});
