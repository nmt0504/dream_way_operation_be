import { inArray } from 'drizzle-orm';

import { payrollPeriods } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { AppError } from '../../lib/app-error';
import { formatMonthVN } from '../../lib/dates';

// Every 'YYYY-MM' from the month of `from` to the month of `to` (dates as 'YYYY-MM-DD')
export function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  for (;;) {
    const month = `${y}-${String(m).padStart(2, '0')}`;
    if (month > last) break;
    months.push(month);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return months;
}

/**
 * [ĐC-8] Throws PAYROLL_LOCKED when one of the months ('YYYY-MM') has an approved payroll period.
 * Must run inside the transaction that does the write: FOR SHARE waits for a concurrent
 * approve / reopen (which holds FOR UPDATE on the period row) and then sees its outcome.
 */
export async function assertPayrollOpen(tx: Tx, months: string[]) {
  const unique = [...new Set(months)];
  if (!unique.length) return;
  const rows = await tx
    .select({ period: payrollPeriods.period, status: payrollPeriods.status })
    .from(payrollPeriods)
    .where(
      inArray(
        payrollPeriods.period,
        unique.map((m) => `${m}-01`),
      ),
    )
    .for('share');
  const locked = rows.find((r) => r.status === 'approved');
  if (locked) {
    const month = locked.period.slice(0, 7);
    throw new AppError(
      409,
      'PAYROLL_LOCKED',
      `Kỳ lương tháng ${formatMonthVN(month)} đã duyệt. Mở lại kỳ lương trước khi sửa.`,
      undefined,
      { month },
    );
  }
}
