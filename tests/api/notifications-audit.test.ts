import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { notifications, teacherRates } from '../../src/db/schema';
import { runNotifyTodo } from '../../src/jobs/notify-todo';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createSession,
  createTeacher,
  createUser,
  resetDb,
  vnDate,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const teacherUser = await createUser({ role: 'teacher' });
  const ha = await createTeacher('Trần Thu Hà', { userId: teacherUser.id });
  const toan = await createClass(q3.id, 'Toán 9A', [ha.id]);
  return { q3, admin, staff, teacherUser, ha, toan };
}

describe('notify-todo job', () => {
  it('notifies each user about their open work, once per day', async () => {
    const ctx = await setup();
    // a session yesterday that nobody marked
    await createSession(ctx.toan.id, ctx.ha.id, new Date(`${vnDate(-1)}T08:00:00+07:00`));

    expect(await runNotifyTodo()).toBe(3);
    const rows = await db.select().from(notifications);
    expect(rows.map((r) => r.userId).sort()).toEqual(
      [ctx.admin.id, ctx.staff.id, ctx.teacherUser.id].sort(),
    );
    expect(rows[0]).toMatchObject({ type: 'unattended_sessions', title: '1 buổi chưa điểm danh' });
    expect(rows[0]!.body).toContain('Toán 9A');

    // restart / second instance on the same day: nothing new
    expect(await runNotifyTodo()).toBe(0);
  });

  it('admins also get pending payroll and missing rates', async () => {
    const ctx = await setup();
    const today = new Date(`${vnDate(0)}T00:00:00Z`);
    const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    await createSession(
      ctx.toan.id,
      ctx.ha.id,
      new Date(`${prev.toISOString().slice(0, 10)}T08:00:00+07:00`),
      {
        attendanceTakenAt: new Date(),
      },
    );
    await runNotifyTodo();
    const adminRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, ctx.admin.id));
    expect(adminRows.map((r) => r.type).sort()).toEqual(['missing_rates', 'payroll_pending']);
    const staffRows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, ctx.staff.id));
    expect(staffRows).toHaveLength(0);

    // once a rate exists the missing-rate reminder stops
    await db.insert(teacherRates).values({
      teacherId: ctx.ha.id,
      rateType: 'hour',
      rate: 300_000,
      effectiveFrom: '2020-01-01',
    });
    await db.delete(notifications);
    await runNotifyTodo();
    const after = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, ctx.admin.id));
    expect(after.map((r) => r.type)).toEqual(['payroll_pending']);
  });
});

describe('notifications', () => {
  async function seed() {
    const ctx = await setup();
    const [n1, n2] = await db
      .insert(notifications)
      .values([
        { userId: ctx.staff.id, type: 'overdue_invoices', title: '2 hóa đơn quá hạn' },
        { userId: ctx.staff.id, type: 'unattended_sessions', title: '1 buổi chưa điểm danh' },
        { userId: ctx.admin.id, type: 'payroll_pending', title: 'Bảng lương chờ duyệt' },
      ])
      .returning();
    return { ...ctx, n1: n1!, n2: n2! };
  }

  it('lists only my notifications with the unread count', async () => {
    const ctx = await seed();
    const res = await api().get('/api/v1/notifications').set(bearer(ctx.staff.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toEqual({ page: 1, page_size: 20, total: 2, unread: 2 });
    // teachers have a bell too
    const teacher = await api().get('/api/v1/notifications').set(bearer(ctx.teacherUser.token));
    expect(teacher.status).toBe(200);
    expect(teacher.body.data).toEqual([]);
  });

  it('marks one as read; someone else’s notification is 404', async () => {
    const ctx = await seed();
    const res = await api()
      .post(`/api/v1/notifications/${ctx.n1.id}/read`)
      .set(bearer(ctx.staff.token));
    expect(res.status).toBe(200);
    expect(res.body.data.read_at).not.toBeNull();

    const unread = await api()
      .get('/api/v1/notifications?unread=true')
      .set(bearer(ctx.staff.token));
    expect(unread.body.data.map((n: { id: string }) => n.id)).toEqual([ctx.n2.id]);
    expect(unread.body.meta.unread).toBe(1);

    const other = await api()
      .post(`/api/v1/notifications/${ctx.n1.id}/read`)
      .set(bearer(ctx.admin.token));
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('NOTIFICATION_NOT_FOUND');
  });

  it('marks all of mine as read', async () => {
    const ctx = await seed();
    const res = await api().post('/api/v1/notifications/read-all').set(bearer(ctx.staff.token));
    expect(res.body.data).toEqual({ updated: 2 });
    const admin = await api().get('/api/v1/notifications').set(bearer(ctx.admin.token));
    expect(admin.body.meta.unread).toBe(1);
  });
});

describe('GET /audit-logs', () => {
  it('admin lists DB-written logs newest first, filterable by action', async () => {
    const ctx = await setup();
    await db.insert(teacherRates).values({
      teacherId: ctx.ha.id,
      rateType: 'hour',
      rate: 300_000,
      effectiveFrom: '2026-01-01',
    });
    await createSession(ctx.toan.id, ctx.ha.id, new Date('2026-03-02T08:00:00+07:00'), {
      attendanceTakenAt: new Date('2026-03-02T02:00:00Z'),
    });
    await api().post('/api/v1/payroll/periods/2026-03/approve').set(bearer(ctx.admin.token));
    await api()
      .post('/api/v1/payroll/periods/2026-03/reopen')
      .set(bearer(ctx.admin.token))
      .send({ reason: 'Sửa điểm danh' });

    const res = await api()
      .get('/api/v1/audit-logs?entity_type=payroll_period')
      .set(bearer(ctx.admin.token));
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(2);
    expect(res.body.data.map((l: { action: string }) => l.action)).toEqual([
      'payroll.reopen',
      'payroll.approve',
    ]);
    expect(res.body.data[0]).toMatchObject({
      actor: { id: ctx.admin.id, full_name: 'Test admin', role: 'admin' },
      new_value: { reason: 'Sửa điểm danh' },
    });

    const filtered = await api()
      .get('/api/v1/audit-logs?action=payroll.approve')
      .set(bearer(ctx.admin.token));
    expect(filtered.body.data).toHaveLength(1);
  });

  it('is admin only', async () => {
    const ctx = await setup();
    const res = await api().get('/api/v1/audit-logs').set(bearer(ctx.staff.token));
    expect(res.status).toBe(403);
  });
});
