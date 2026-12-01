import { and, count, desc, eq, isNull } from 'drizzle-orm';

import { db } from '../../db';
import { notifications } from '../../db/schema';
import { notFoundError } from '../../lib/app-error';
import { type Pagination, offsetOf } from '../../lib/pagination';

const notificationDto = (n: typeof notifications.$inferSelect) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  payload: n.payload,
  read_at: n.readAt,
  created_at: n.createdAt,
});

export async function listMine(userId: string, p: Pagination, unreadOnly: boolean) {
  const mine = eq(notifications.userId, userId);
  const unread = and(mine, isNull(notifications.readAt));
  const where = unreadOnly ? unread : mine;
  const [rows, [total], [unreadCount]] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(where)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(notifications).where(where),
    db.select({ value: count() }).from(notifications).where(unread),
  ]);
  return {
    data: rows.map(notificationDto),
    meta: {
      page: p.page,
      page_size: p.page_size,
      total: total?.value ?? 0,
      // for the bell badge, independent of the filter
      unread: unreadCount?.value ?? 0,
    },
  };
}

// Only the owner can read their notification; anyone else gets 404. Reading twice keeps the first time.
export async function markRead(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
  if (!row) throw notFoundError('NOTIFICATION_NOT_FOUND', 'Không tìm thấy thông báo');
  if (row.readAt) return notificationDto(row);
  const [updated] = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(eq(notifications.id, id))
    .returning();
  return notificationDto(updated!);
}

export async function markAllRead(userId: string) {
  const rows = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
    .returning({ id: notifications.id });
  return { updated: rows.length };
}
