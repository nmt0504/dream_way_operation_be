import { eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { classes, enrollments, invoices } from '../../src/db/schema';
import { runGenerateInvoices } from '../../src/jobs/generate-invoices';
import { billingPeriod, generateInvoices } from '../../src/modules/invoices/invoices.generator';
import { OPENING_COLUMNS, importOpeningBalances } from '../../src/modules/invoices/opening-balance';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createEnrolledStudent,
  createUser,
  resetDb,
  vnDate,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

const monthClass = {
  feeCycle: 'month' as const,
  feeAmount: 1_000_000,
  dueDay: 10,
  startsOn: null,
  endsOn: null,
};

describe('billingPeriod', () => {
  it('month: calendar month, due on due_day, never before the enrollment start', () => {
    expect(billingPeriod(monthClass, '2026-01-01', '2026-02-14')).toEqual({
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
      dueDate: '2026-02-10',
    });
    // joined on the 15th: full month fee, due on the joining day
    expect(billingPeriod(monthClass, '2026-03-15', '2026-03-15')).toEqual({
      periodStart: '2026-03-01',
      periodEnd: '2026-03-31',
      dueDate: '2026-03-15',
    });
  });

  it('course: one period from the later start to the class end', () => {
    const course = {
      ...monthClass,
      feeCycle: 'course' as const,
      startsOn: '2026-09-05',
      endsOn: '2026-12-20',
    };
    expect(billingPeriod(course, '2026-09-01', '2026-09-01')).toEqual({
      periodStart: '2026-09-05',
      periodEnd: '2026-12-20',
      dueDate: '2026-09-10',
    });
    expect(billingPeriod(course, '2026-10-20', '2026-10-20')).toEqual({
      periodStart: '2026-10-20',
      periodEnd: '2026-12-20',
      dueDate: '2026-10-20',
    });
  });
});

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const klass = await createClass(q3.id, 'Toán 9A');
  await db
    .update(classes)
    .set({ feeAmount: 1_500_000, dueDay: 28 })
    .where(eq(classes.id, klass.id));
  return { q3, admin, staff, klass };
}

const monthStart = `${vnDate(0).slice(0, 7)}-01`;

describe('POST /enrollments with auto_invoice_on_enroll', () => {
  it('creates the first invoice when the flag is on', async () => {
    const { admin, staff, klass } = await setup();
    const enroll = () =>
      api()
        .post('/api/v1/enrollments')
        .set(bearer(staff.token))
        .send({ class_id: klass.id, student: { full_name: 'Nguyễn Minh Anh' } });

    const off = await enroll();
    expect(off.status).toBe(201);
    expect(off.body.data.invoice).toBeNull();

    const flag = await api()
      .patch('/api/v1/settings')
      .set(bearer(admin.token))
      .send({ auto_invoice_on_enroll: true });
    expect(flag.body.data.auto_invoice_on_enroll).toBe(true);

    const on = await enroll();
    expect(on.status).toBe(201);
    expect(on.body.data.invoice).toMatchObject({
      period_start: monthStart,
      due_date:
        `${vnDate(0).slice(0, 7)}-28` < vnDate(0) ? vnDate(0) : `${vnDate(0).slice(0, 7)}-28`,
      total_amount: 1_500_000,
      status: 'unpaid',
    });
    const [row] = await db.select().from(invoices).where(eq(invoices.id, on.body.data.invoice.id));
    expect(row).toMatchObject({ source: 'auto', enrollmentId: on.body.data.id });
  });

  it('no invoice for a free class', async () => {
    const { admin, staff, klass } = await setup();
    await db.update(classes).set({ feeAmount: 0 }).where(eq(classes.id, klass.id));
    await api()
      .patch('/api/v1/settings')
      .set(bearer(admin.token))
      .send({ auto_invoice_on_enroll: true });
    const res = await api()
      .post('/api/v1/enrollments')
      .set(bearer(staff.token))
      .send({ class_id: klass.id, student: { full_name: 'Nguyễn Minh Anh' } });
    expect(res.body.data.invoice).toBeNull();
  });
});

describe('generate-invoices', () => {
  it('bills each active enrollment once per period; re-running creates nothing', async () => {
    const { q3, klass } = await setup();
    await createEnrolledStudent(q3.id, klass.id, 'A');
    await createEnrolledStudent(q3.id, klass.id, 'B');

    expect(await runGenerateInvoices()).toBe(2);
    expect(await runGenerateInvoices()).toBe(0);
    const rows = await db.select().from(invoices);
    expect(rows.map((r) => [r.periodStart, r.totalAmount, r.source])).toEqual([
      [monthStart, 1_500_000, 'auto'],
      [monthStart, 1_500_000, 'auto'],
    ]);
  });

  it('skips paused / ended enrollments, closed or free classes; keeps the current invoice', async () => {
    const { q3, klass } = await setup();
    const active = await createEnrolledStudent(q3.id, klass.id, 'A');
    await createEnrolledStudent(q3.id, klass.id, 'B', 'paused');
    await createEnrolledStudent(q3.id, klass.id, 'C', 'ended');
    const closed = await createClass(q3.id, 'Lớp đã đóng');
    await db.update(classes).set({ status: 'closed' }).where(eq(classes.id, closed.id));
    await createEnrolledStudent(q3.id, closed.id, 'D');
    const free = await createClass(q3.id, 'Lớp miễn phí');
    await db.update(classes).set({ feeAmount: 0 }).where(eq(classes.id, free.id));
    await createEnrolledStudent(q3.id, free.id, 'E');

    expect(await generateInvoices(db)).toBe(1);

    // pausing (bảo lưu) keeps this period's invoice and stops the next ones
    await db
      .update(enrollments)
      .set({ status: 'paused' })
      .where(eq(enrollments.id, active.enrollment.id));
    const nextMonth = new Date(`${monthStart}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    expect(await generateInvoices(db, nextMonth.toISOString().slice(0, 10))).toBe(0);
    expect(await db.select().from(invoices)).toHaveLength(1);
  });

  it('an invoice cancelled by staff is not generated again', async () => {
    const { q3, klass, admin } = await setup();
    await createEnrolledStudent(q3.id, klass.id, 'A');
    await generateInvoices(db);
    const [inv] = await db.select().from(invoices);
    await api()
      .post(`/api/v1/invoices/${inv!.id}/cancel`)
      .set(bearer(admin.token))
      .send({ reason: 'Học bổng' });
    expect(await generateInvoices(db)).toBe(0);
  });

  it('course classes get a single invoice', async () => {
    const { q3, klass } = await setup();
    await db
      .update(classes)
      .set({ feeCycle: 'course', startsOn: '2026-01-01', endsOn: '2027-12-31' })
      .where(eq(classes.id, klass.id));
    await createEnrolledStudent(q3.id, klass.id, 'A');
    expect(await generateInvoices(db)).toBe(1);
    const nextMonth = new Date(`${monthStart}T00:00:00Z`);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    expect(await generateInvoices(db, nextMonth.toISOString().slice(0, 10))).toBe(0);
    const [row] = await db.select().from(invoices);
    expect(row).toMatchObject({ periodStart: '2026-01-01', periodEnd: '2027-12-31' });
  });

  it('POST /invoices/generate runs it by hand (admin only)', async () => {
    const { q3, klass, admin, staff } = await setup();
    await createEnrolledStudent(q3.id, klass.id, 'A');
    expect((await api().post('/api/v1/invoices/generate').set(bearer(staff.token))).status).toBe(
      403,
    );
    const res = await api().post('/api/v1/invoices/generate').set(bearer(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ created: 1 });
  });
});

async function openingFile(rows: (string | number)[][]) {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Công nợ');
  sheet.addRow(OPENING_COLUMNS.map((c) => c.header));
  for (const r of rows) sheet.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('opening balance import [ĐC-7]', () => {
  it('creates one opening_balance invoice per student and totals them', async () => {
    const { q3, klass } = await setup();
    const other = await createClass(q3.id, 'Văn 9A');
    const a = await createEnrolledStudent(q3.id, klass.id, 'A');
    const b = await createEnrolledStudent(q3.id, klass.id, 'B');
    await db.insert(enrollments).values({
      studentId: b.student.id,
      classId: other.id,
      startDate: '2026-01-01',
    });

    const file = await openingFile([
      [a.student.code, '', '1.200.000', '', ''],
      [b.student.code, 'văn 9a', 800_000, '15/01/2027', 'Nợ tháng 11'],
    ]);
    const result = await db.transaction((tx) => importOpeningBalances(tx, file, '2026-12-01'));
    expect(result).toMatchObject({ ok: true, total: 2_000_000 });

    const rows = await db.select().from(invoices);
    expect(
      rows.map((r) => [r.studentId, r.classId, r.totalAmount, r.dueDate, r.source, r.note]),
    ).toEqual([
      [
        a.student.id,
        klass.id,
        1_200_000,
        '2026-12-01',
        'opening_balance',
        'Công nợ đầu kỳ chuyển từ sổ giấy',
      ],
      [b.student.id, other.id, 800_000, '2027-01-15', 'opening_balance', 'Nợ tháng 11'],
    ]);
    // opening balances count in the student's fee status
    const profile = await api()
      .get(`/api/v1/students/${a.student.id}`)
      .set(bearer((await createUser()).token));
    expect(profile.body.data.fee).toMatchObject({ status: 'owing', outstanding: 1_200_000 });

    // a second import is refused
    await expect(
      db.transaction((tx) => importOpeningBalances(tx, file, '2026-12-01')),
    ).rejects.toThrow('Đã nhập công nợ đầu kỳ');
  });

  it('writes nothing when any row is invalid', async () => {
    const { q3, klass } = await setup();
    const other = await createClass(q3.id, 'Văn 9A');
    const a = await createEnrolledStudent(q3.id, klass.id, 'A');
    await db.insert(enrollments).values({
      studentId: a.student.id,
      classId: other.id,
      startDate: '2026-01-01',
    });
    const b = await createEnrolledStudent(q3.id, klass.id, 'B');

    const file = await openingFile([
      [a.student.code, '', 100_000, '', ''],
      [b.student.code, '', -5, '31/02/2027', ''],
      [b.student.code, '', 100_000, '', ''],
      ['HV-9999', '', 100_000, '', ''],
    ]);
    const result = await db.transaction((tx) => importOpeningBalances(tx, file, '2026-12-01'));
    expect(result.ok).toBe(false);
    expect(result.rows.map((r) => r.errors)).toEqual([
      ['Học viên đang học nhiều lớp hoặc không học lớp nào: điền cột Lớp'],
      ['Số tiền nợ phải là số nguyên > 0', 'Hạn đóng phải theo dạng dd/mm/yyyy'],
      [`Học viên ${b.student.code} xuất hiện nhiều dòng`],
      ['Không có học viên HV-9999'],
    ]);
    expect(await db.select().from(invoices)).toHaveLength(0);
  });
});
