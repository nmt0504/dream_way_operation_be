import { sql } from 'drizzle-orm';

import { logger } from '../config/logger';
import { db } from '../db';
import { scheduleDaily } from './daily';

// Invoices become overdue the day after their due date (business decision, phase 3)
export async function runMarkOverdue() {
  const started = Date.now();
  const result = await db.execute<{ n: number }>(sql`select core.mark_overdue_invoices() as n`);
  const updated = result.rows[0]?.n ?? 0;
  logger.info({ job: 'mark-overdue', updated, ms: Date.now() - started }, 'job finished');
  return updated;
}

export const startMarkOverdueJob = () => scheduleDaily('mark-overdue', 0, 5, runMarkOverdue);
