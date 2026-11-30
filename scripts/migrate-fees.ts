/**
 * One-off fee data migration before phase 3 goes live [ĐC-7]:
 *   1. current-period invoices for every live enrollment (same as the generate-invoices job)
 *   2. opening balances from the center's Excel file (one opening_balance invoice per student)
 * Everything runs in one transaction; --dry-run rolls it back after printing the totals.
 *
 *   pnpm fees:migrate --file cong-no.xlsx --dry-run   # on a copy of the DB, compare with the ledger
 *   pnpm fees:migrate --file cong-no.xlsx             # for real
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { sql } from 'drizzle-orm';

import { db, pool } from '../src/db';
import { todayVN } from '../src/lib/dates';
import { formatVND } from '../src/lib/money';
import { generateInvoices } from '../src/modules/invoices/invoices.generator';
import { importOpeningBalances } from '../src/modules/invoices/opening-balance';

class DryRunRollback extends Error {}

const { values } = parseArgs({
  options: { file: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
});

(async () => {
  if (!values.file) throw new Error('Thiếu --file <đường dẫn file Excel công nợ>');
  const file = readFileSync(values.file);
  const dryRun = values['dry-run'];

  try {
    await db.transaction(async (tx) => {
      const generated = await generateInvoices(tx);
      console.log(`1. Hóa đơn kỳ hiện tại đã sinh: ${generated}`);

      const opening = await importOpeningBalances(tx, file, todayVN());
      if (!opening.ok) {
        for (const r of opening.rows.filter((x) => x.errors.length)) {
          console.error(`   Dòng ${r.row} (${r.student_code}): ${r.errors.join('; ')}`);
        }
        throw new Error('File công nợ có lỗi, chưa ghi gì. Sửa file rồi chạy lại.');
      }
      console.log(
        `2. Công nợ đầu kỳ: ${opening.rows.length} học viên, ${formatVND(opening.total)}`,
      );

      const [all] = (
        await tx.execute<{ outstanding: string; students: string }>(sql`
          select coalesce(sum(outstanding), 0) as outstanding,
                 count(*) filter (where outstanding > 0) as students
            from core.v_student_fee_status`)
      ).rows;
      console.log(
        `3. Tổng công nợ toàn trung tâm (đối chiếu với sổ): ${formatVND(Number(all?.outstanding ?? 0))}` +
          ` – ${all?.students ?? 0} học viên còn nợ`,
      );
      if (dryRun) throw new DryRunRollback();
    });
    console.log('Đã ghi vào DB.');
  } catch (err) {
    if (!(err instanceof DryRunRollback)) throw err;
    console.log('Chạy thử (--dry-run): đã hoàn tác, không ghi gì.');
  }
})()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
