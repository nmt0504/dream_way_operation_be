import { eq, isNotNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import {
  auditLogs,
  classSchedules,
  payrollItems,
  sessions,
  teacherRates,
} from '../../src/db/schema';
import { todayVN } from '../../src/lib/dates';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createSession,
  createTeacher,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

const MONTH = '2026-03';
const at = (day: number, hour = 8) =>
  new Date(`${MONTH}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+07:00`);
const TAKEN = { attendanceTakenAt: new Date('2026-04-01T00:00:00Z') };

/**
 * March 2026, every session 90 minutes:
 * - Hà (300.000đ/giờ): 3 sessions of Toán 9A + 1 substitute session of Vật lý 8A -> 6h = 1.800.000đ
 * - Quân (450.000đ/buổi): 1 session of Vật lý 8A -> 450.000đ
 * - Mai: 1 session of Hóa 9, no rate yet
 * plus one unattended past session (not paid) and one cancelled session (not paid).
 */
async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const teacherUser = await createUser({ role: 'teacher' });
  const ha = await createTeacher('Trần Thu Hà');
  const quan = await createTeacher('Lê Minh Quân');
  const mai = await createTeacher('Vũ Thanh Mai');
  await db.insert(teacherRates).values([
    { teacherId: ha.id, rateType: 'hour', rate: 300_000, effectiveFrom: '2026-01-01' },
    { teacherId: quan.id, rateType: 'session', rate: 450_000, effectiveFrom: '2026-01-01' },
  ]);
  const toan = await createClass(q3.id, 'Toán 9A', [ha.id]);
  const ly = await createClass(q3.id, 'Vật lý 8A', [quan.id]);
  const hoa = await createClass(q3.id, 'Hóa 9', [mai.id]);
  const [lySchedule] = await db
    .insert(classSchedules)
    .values({
      classId: ly.id,
      weekday: 3,
      startTime: '08:00',
      durationMin: 90,
      teacherId: quan.id,
      validFrom: '2026-01-01',
    })
    .returning();

  for (const day of [2, 9, 16]) await createSession(toan.id, ha.id, at(day), TAKEN);
  await createSession(ly.id, quan.id, at(4), { ...TAKEN, scheduleId: lySchedule!.id });
  const sub = await createSession(ly.id, ha.id, at(11), {
    ...TAKEN,
    scheduleId: lySchedule!.id,
  });
  await createSession(hoa.id, mai.id, at(5), TAKEN);
  const unattended = await createSession(toan.id, ha.id, at(23));
  await createSession(toan.id, ha.id, at(24), { status: 'cancelled', cancelReason: 'Nghỉ' });

  return { q3, admin, staff, teacherUser, ha, quan, mai, toan, ly, hoa, sub, unattended };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

const addMaiRate = (ctx: Ctx) =>
  db.insert(teacherRates).values({
    teacherId: ctx.mai.id,
    rateType: 'hour',
    rate: 200_000,
    effectiveFrom: '2026-02-01',
  });

const approve = (ctx: Ctx, month = MONTH) =>
  api().post(`/api/v1/payroll/periods/${month}/approve`).set(bearer(ctx.admin.token));

describe('payroll permissions', () => {
  it('only admins can use payroll endpoints', async () => {
    const ctx = await setup();
    for (const token of [ctx.staff.token, ctx.teacherUser.token]) {
      const list = await api().get('/api/v1/payroll/periods').set(bearer(token));
      expect(list.status).toBe(403);
      const detail = await api().get(`/api/v1/payroll/periods/${MONTH}`).set(bearer(token));
      expect(detail.status).toBe(403);
      const res = await api().post(`/api/v1/payroll/periods/${MONTH}/approve`).set(bearer(token));
      expect(res.status).toBe(403);
    }
  });

  it('rejects a malformed month', async () => {
    const ctx = await setup();
    const res = await api().get('/api/v1/payroll/periods/2026-13').set(bearer(ctx.admin.token));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', field: 'month' });
  });
});

describe('GET /payroll/periods/{month}', () => {
  it('computes the pending payroll from attended sessions, matching the hand calculation', async () => {
    const ctx = await setup();
    const res = await api().get(`/api/v1/payroll/periods/${MONTH}`).set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d).toMatchObject({
      month: MONTH,
      status: 'pending',
      approved_at: null,
      can_approve: false,
    });

    const byName = Object.fromEntries(
      d.items.map((i: { teacher: { full_name: string } }) => [i.teacher.full_name, i]),
    );
    expect(byName['Trần Thu Hà']).toMatchObject({
      sessions_count: 4,
      hours: 6,
      substitute_sessions: 1,
      rate_type: 'hour',
      rate: 300_000,
      amount: 1_800_000,
    });
    expect(byName['Lê Minh Quân']).toMatchObject({
      sessions_count: 1,
      substitute_sessions: 0,
      rate_type: 'session',
      amount: 450_000,
    });
    expect(byName['Vũ Thanh Mai']).toMatchObject({ sessions_count: 1, rate: null, amount: null });
    expect(d.totals).toEqual({
      teachers: 3,
      sessions: 6,
      hours: 9,
      amount: 2_250_000,
      substitute_sessions: 1,
    });
  });

  it('warns about unattended sessions and teachers without a rate', async () => {
    const ctx = await setup();
    const res = await api().get(`/api/v1/payroll/periods/${MONTH}`).set(bearer(ctx.admin.token));
    const { alerts } = res.body.data;
    expect(alerts.missing_rate_teachers).toEqual([
      { id: ctx.mai.id, full_name: 'Vũ Thanh Mai', honorific: 'co' },
    ]);
    expect(alerts.unattended_sessions).toHaveLength(1);
    expect(alerts.unattended_sessions[0]).toMatchObject({
      id: ctx.unattended.id,
      local_date: '2026-03-23',
      class: { name: 'Toán 9A' },
      teacher: { full_name: 'Trần Thu Hà' },
    });
  });

  it('returns an empty pending period for a month without data', async () => {
    const ctx = await setup();
    const res = await api().get('/api/v1/payroll/periods/2025-01').set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'pending',
      items: [],
      totals: { teachers: 0, amount: 0 },
      can_approve: true,
    });
  });
});

describe('GET /payroll/periods/{month}/teachers/{id}', () => {
  it('lists paid sessions, substitute sessions included and credited to who taught them', async () => {
    const ctx = await setup();
    const res = await api()
      .get(`/api/v1/payroll/periods/${MONTH}/teachers/${ctx.ha.id}`)
      .set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.teacher).toMatchObject({ id: ctx.ha.id, full_name: 'Trần Thu Hà' });
    expect(d.summary).toEqual({
      sessions_count: 4,
      hours: 6,
      substitute_sessions: 1,
      rate_type: 'hour',
      rate: 300_000,
      amount: 1_800_000,
    });
    expect(d.sessions).toHaveLength(4);
    const sub = d.sessions.find((s: { id: string }) => s.id === ctx.sub.id);
    expect(sub).toMatchObject({
      is_substitute: true,
      substitute_for: { id: ctx.quan.id, full_name: 'Lê Minh Quân' },
      class: { name: 'Vật lý 8A' },
      duration_min: 90,
      amount: 450_000,
    });
    // the substitute session is not paid to the scheduled teacher
    const quan = await api()
      .get(`/api/v1/payroll/periods/${MONTH}/teachers/${ctx.quan.id}`)
      .set(bearer(ctx.admin.token));
    expect(quan.body.data.sessions.map((s: { id: string }) => s.id)).not.toContain(ctx.sub.id);
  });

  it('404 for an unknown teacher', async () => {
    const ctx = await setup();
    const res = await api()
      .get(`/api/v1/payroll/periods/${MONTH}/teachers/00000000-0000-4000-8000-000000000000`)
      .set(bearer(ctx.admin.token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('TEACHER_NOT_FOUND');
  });
});

describe('POST /payroll/periods/{month}/approve', () => {
  it('PAYROLL_MISSING_RATE while a teacher has no rate in the period', async () => {
    const ctx = await setup();
    const res = await approve(ctx);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYROLL_MISSING_RATE');
    expect(res.body.error.teachers).toEqual([
      { id: ctx.mai.id, full_name: 'Vũ Thanh Mai', honorific: 'co' },
    ]);
    // nothing was approved or locked
    const locked = await db.select().from(sessions).where(isNotNull(sessions.payrollPeriodId));
    expect(locked).toHaveLength(0);
    const detail = await api().get(`/api/v1/payroll/periods/${MONTH}`).set(bearer(ctx.admin.token));
    expect(detail.body.data.status).toBe('pending');
  });

  it('snapshots pay lines, locks the sessions and writes the audit log', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    const res = await approve(ctx);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'approved',
      approved_by: { id: ctx.admin.id },
      can_approve: false,
      // Mai: 1.5h * 200.000đ = 300.000đ
      totals: { amount: 2_550_000, sessions: 6, teachers: 3 },
    });
    expect(res.body.data.approved_at).not.toBeNull();

    const items = await db.select().from(payrollItems);
    expect(items).toHaveLength(3);
    const lockedSessions = await db
      .select({ id: sessions.id, periodId: sessions.payrollPeriodId })
      .from(sessions);
    // the 6 attended sessions are locked; unattended and cancelled ones are not
    expect(lockedSessions.filter((s) => s.periodId).length).toBe(6);
    expect(lockedSessions.find((s) => s.id === ctx.unattended.id)!.periodId).toBeNull();

    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'payroll.approve'));
    expect(log).toMatchObject({ actorId: ctx.admin.id, entityType: 'payroll_period' });
    expect(log!.newValue).toMatchObject({ total: 2_550_000 });
  });

  it('approved figures stay frozen when a rate changes later', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    await approve(ctx);
    await db.insert(teacherRates).values({
      teacherId: ctx.ha.id,
      rateType: 'hour',
      rate: 999_000,
      effectiveFrom: '2026-02-15',
    });
    const res = await api().get(`/api/v1/payroll/periods/${MONTH}`).set(bearer(ctx.admin.token));
    expect(res.body.data.totals.amount).toBe(2_550_000);
  });

  it('PAYROLL_ALREADY_APPROVED when approving twice', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    expect((await approve(ctx)).status).toBe(200);
    const res = await approve(ctx);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYROLL_ALREADY_APPROVED');
  });

  it('PAYROLL_PERIOD_NOT_ENDED for the current or a future month', async () => {
    const ctx = await setup();
    const current = todayVN().slice(0, 7);
    const [y, m] = current.split('-').map(Number) as [number, number];
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    for (const month of [current, next]) {
      const res = await approve(ctx, month);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('PAYROLL_PERIOD_NOT_ENDED');
    }
    const detail = await api()
      .get(`/api/v1/payroll/periods/${current}`)
      .set(bearer(ctx.admin.token));
    expect(detail.body.data).toMatchObject({ status: 'pending', can_approve: false });
  });
});

describe('POST /payroll/periods/{month}/reopen', () => {
  const reopen = (ctx: Ctx, body: object) =>
    api().post(`/api/v1/payroll/periods/${MONTH}/reopen`).set(bearer(ctx.admin.token)).send(body);

  it('PAYROLL_REOPEN_REASON_REQUIRED without a reason', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    await approve(ctx);
    for (const body of [{}, { reason: '   ' }]) {
      const res = await reopen(ctx, body);
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({
        code: 'PAYROLL_REOPEN_REASON_REQUIRED',
        field: 'reason',
      });
    }
  });

  it('PAYROLL_NOT_APPROVED for a pending or unknown period', async () => {
    const ctx = await setup();
    const res = await reopen(ctx, { reason: 'Sửa điểm danh' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYROLL_NOT_APPROVED');
  });

  it('reopen, fix attendance, approve again: the total is recomputed', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    await approve(ctx);

    const res = await reopen(ctx, { reason: 'Buổi 23/03 chưa điểm danh, cần bổ sung' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'pending', approved_by: null });
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, 'payroll.reopen'));
    expect(log!.newValue).toEqual({ reason: 'Buổi 23/03 chưa điểm danh, cần bổ sung' });
    const locked = await db.select().from(sessions).where(isNotNull(sessions.payrollPeriodId));
    expect(locked).toHaveLength(0);

    // the forgotten session is now marked through the API (unlocked again)
    const save = await api()
      .put(`/api/v1/sessions/${ctx.unattended.id}/attendance`)
      .set(bearer(ctx.staff.token))
      .send({ records: [] });
    expect(save.status).toBe(200);

    const again = await approve(ctx);
    expect(again.status).toBe(200);
    // Hà gains 1.5h * 300.000đ
    expect(again.body.data.totals.amount).toBe(2_550_000 + 450_000);
    expect(
      again.body.data.items.find((i: { teacher: { id: string } }) => i.teacher.id === ctx.ha.id),
    ).toMatchObject({ sessions_count: 5, hours: 7.5, amount: 2_250_000 });
  });
});

describe('GET /payroll/periods', () => {
  it('lists months with attended sessions or a period row, newest first', async () => {
    const ctx = await setup();
    await addMaiRate(ctx);
    // an April session for Hà, still pending
    await createSession(ctx.toan.id, ctx.ha.id, new Date('2026-04-06T08:00:00+07:00'), TAKEN);
    await approve(ctx);

    const res = await api().get('/api/v1/payroll/periods').set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 1, page_size: 20, total: 2 });
    expect(res.body.data).toEqual([
      expect.objectContaining({
        month: '2026-04',
        status: 'pending',
        teachers: 1,
        sessions: 1,
        amount: 450_000,
        missing_rate_teachers: 0,
      }),
      expect.objectContaining({
        month: MONTH,
        status: 'approved',
        approved_by: { id: ctx.admin.id, full_name: 'Test admin' },
        teachers: 3,
        sessions: 6,
        hours: 9,
        amount: 2_550_000,
      }),
    ]);
  });
});
