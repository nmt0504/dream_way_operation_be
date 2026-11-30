import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import ExcelJS from 'exceljs';

import { classes, enrollments, invoices, students } from '../../db/schema';
import type { Tx } from '../../db/tx';
import { cellText, parseDate } from '../students/students.import';
import { insertInvoice } from './invoices.generator';

/**
 * Opening balances from the center's paper ledger [ĐC-7]: one `opening_balance` invoice per student
 * who still owes money. Run once, by scripts/migrate-fees.ts.
 */
export const OPENING_COLUMNS = [
  { key: 'student_code', header: 'Mã HV' },
  // optional when the student is in exactly one live class
  { key: 'class', header: 'Lớp' },
  { key: 'amount', header: 'Số tiền nợ' },
  // optional, defaults to the cut-over date
  { key: 'due_date', header: 'Hạn đóng' },
  { key: 'note', header: 'Ghi chú' },
] as const;

export type OpeningRowResult = {
  row: number;
  student_code: string;
  amount: number;
  errors: string[];
};

const normalize = (v: string) => v.replace(/\*/g, '').trim().toLowerCase().normalize('NFC');

async function readSheet(file: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file as unknown as ArrayBuffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('File không có sheet nào');
  const header = sheet.getRow(1);
  OPENING_COLUMNS.forEach((c, i) => {
    if (normalize(cellText(header.getCell(i + 1).value)) !== normalize(c.header)) {
      throw new Error(
        `Sai mẫu: dòng 1 phải là các cột ${OPENING_COLUMNS.map((x) => `"${x.header}"`).join(', ')}`,
      );
    }
  });
  const rows: { row: number; cells: string[] }[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const cells = OPENING_COLUMNS.map((_, i) => cellText(sheet.getRow(r).getCell(i + 1).value));
    if (cells.some((c) => c !== '')) rows.push({ row: r, cells });
  }
  return rows;
}

/**
 * Validates every row, then creates the invoices only when no row has an error (all or nothing).
 * Runs inside the caller's transaction so a dry run can roll everything back.
 */
export async function importOpeningBalances(tx: Tx, file: Buffer, cutoverDate: string) {
  const [existing] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.source, 'opening_balance'))
    .limit(1);
  if (existing) throw new Error('Đã nhập công nợ đầu kỳ trước đó, không nhập lại được');

  const rows = await readSheet(file);
  const codes = [...new Set(rows.map((r) => r.cells[0]!.toUpperCase()).filter(Boolean))];
  const found = codes.length
    ? await tx
        .select({ id: students.id, code: students.code })
        .from(students)
        .where(inArray(students.code, codes))
    : [];
  const studentByCode = new Map(found.map((s) => [s.code, s.id]));
  const live = found.length
    ? await tx
        .select({ studentId: enrollments.studentId, classId: classes.id, name: classes.name })
        .from(enrollments)
        .innerJoin(classes, eq(classes.id, enrollments.classId))
        .where(
          and(
            inArray(
              enrollments.studentId,
              found.map((s) => s.id),
            ),
            ne(enrollments.status, 'ended'),
          ),
        )
    : [];

  const seen = new Set<string>();
  const parsed = rows.map(({ row, cells }) => {
    const [rawCode = '', className = '', rawAmount = '', rawDue = '', note = ''] = cells;
    const code = rawCode.toUpperCase();
    const errors: string[] = [];
    const studentId = studentByCode.get(code);
    if (!code) errors.push('Thiếu mã học viên');
    else if (!studentId) errors.push(`Không có học viên ${code}`);
    else if (seen.has(code)) errors.push(`Học viên ${code} xuất hiện nhiều dòng`);
    seen.add(code);

    const amount = Number(rawAmount.replace(/[.,\s]/g, ''));
    if (!Number.isInteger(amount) || amount <= 0) errors.push('Số tiền nợ phải là số nguyên > 0');

    const dueDate = rawDue ? parseDate(rawDue) : cutoverDate;
    if (!dueDate) errors.push('Hạn đóng phải theo dạng dd/mm/yyyy');

    const studentClasses = live.filter((l) => l.studentId === studentId);
    const matches = className
      ? studentClasses.filter((c) => normalize(c.name) === normalize(className))
      : studentClasses;
    if (studentId && matches.length !== 1) {
      errors.push(
        className
          ? `Học viên không đang học lớp "${className}"`
          : 'Học viên đang học nhiều lớp hoặc không học lớp nào: điền cột Lớp',
      );
    }
    return {
      result: { row, student_code: code, amount, errors } satisfies OpeningRowResult,
      studentId,
      classId: matches[0]?.classId,
      dueDate,
      note,
    };
  });

  const results = parsed.map((p) => p.result);
  if (results.some((r) => r.errors.length)) return { ok: false as const, rows: results };

  for (const p of parsed) {
    await insertInvoice(tx, {
      studentId: p.studentId!,
      classId: p.classId!,
      enrollmentId: null,
      periodStart: cutoverDate,
      periodEnd: cutoverDate,
      dueDate: p.dueDate!,
      totalAmount: p.result.amount,
      source: 'opening_balance',
      note: p.note || 'Công nợ đầu kỳ chuyển từ sổ giấy',
    });
  }
  const [total] = await tx
    .select({ value: sql<string>`coalesce(sum(${invoices.totalAmount}), 0)` })
    .from(invoices)
    .where(eq(invoices.source, 'opening_balance'));
  return { ok: true as const, rows: results, total: Number(total?.value ?? 0) };
}
