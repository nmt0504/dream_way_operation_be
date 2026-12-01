import { and, eq, inArray, sql } from 'drizzle-orm';

import { logger } from '../config/logger';
import { db } from '../db';
import { notifications } from '../db/schema';
import { formatMonthVN, todayVN } from '../lib/dates';
import { formatVND } from '../lib/money';
import { OPERATION_ROLES } from '../lib/permissions';
import type { AuthUser } from '../middlewares/authenticate';
import { type TodoItem, todo } from '../modules/dashboard/dashboard.service';
import { scheduleDaily } from './daily';

const dayMonth = (d: Date) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
  }).format(d);

function render(item: TodoItem): { title: string; body: string } {
  switch (item.type) {
    case 'overdue_invoices':
      return {
        title: `${item.count} hóa đơn quá hạn`,
        body: `Tổng ${formatVND(item.amount)} chưa thu`,
      };
    case 'unattended_sessions':
      return {
        title: `${item.count} buổi chưa điểm danh`,
        body: item.sessions
          .slice(0, 3)
          .map((s) => `${s.class.name} · ${dayMonth(s.starts_at)}`)
          .join(', '),
      };
    case 'payroll_pending':
      return {
        title: `Bảng lương tháng ${formatMonthVN(item.month)} chờ duyệt`,
        body: `${formatVND(item.amount)} · ${item.teachers} giáo viên`,
      };
    case 'missing_rates':
      return {
        title: 'Đơn giá giáo viên còn thiếu',
        body: item.teachers.map((t) => t.full_name).join(', '),
      };
  }
}

/**
 * Bell notifications for open work: one per item type per user per day. Re-running on the same
 * day (restart, several instances) skips types already notified today.
 */
export async function runNotifyTodo() {
  const started = Date.now();
  const date = todayVN();
  const accounts = await db.query.users.findMany({
    where: { status: 'active', role: { in: [...OPERATION_ROLES] } },
    columns: { id: true, role: true, mustChangePassword: true },
    with: { branches: { columns: { id: true } } },
  });

  let created = 0;
  for (const account of accounts) {
    const user: AuthUser = {
      id: account.id,
      role: account.role as AuthUser['role'],
      branchIds: account.branches.map((b) => b.id),
      mustChangePassword: account.mustChangePassword,
    };
    const items = await todo(user);
    if (!items.length) continue;

    const sent = await db
      .select({ type: notifications.type })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, user.id),
          inArray(
            notifications.type,
            items.map((i) => i.type),
          ),
          sql`${notifications.payload}->>'date' = ${date}`,
        ),
      );
    const already = new Set(sent.map((s) => s.type));
    const fresh = items.filter((i) => !already.has(i.type));
    if (!fresh.length) continue;

    await db.insert(notifications).values(
      fresh.map((item) => ({
        userId: user.id,
        type: item.type,
        ...render(item),
        payload: { ...item, date },
      })),
    );
    created += fresh.length;
  }
  logger.info({ job: 'notify-todo', created, ms: Date.now() - started }, 'job finished');
  return created;
}

export const startNotifyTodoJob = () => scheduleDaily('notify-todo', 7, 0, runNotifyTodo);
