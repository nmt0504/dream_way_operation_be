import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { auditLogs, classes, invoices, payments } from '../../src/db/schema';
import { runMarkOverdue } from '../../src/jobs/mark-overdue';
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

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const q7 = await createBranch('Cơ sở Q.7');
  const admin = await createUser();
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const otherStaff = await createUser({ role: 'staff', branchIds: [q7.id] });
  const teacher = await createUser({ role: 'teacher' });
  const klass = await createClass(q3.id, 'Toán 9A');
  const { student, enrollment } = await createEnrolledStudent(q3.id, klass.id, 'Nguyễn Minh Anh');
  return { q3, q7, admin, staff, otherStaff, teacher, klass, student, enrollment };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

// Manual invoice through the API (3.200.000đ by default)
async function newInvoice(ctx: Ctx, extra: object = {}) {
  const res = await api()
    .post('/api/v1/invoices')
    .set(bearer(ctx.staff.token))
    .send({
      student_id: ctx.student.id,
      class_id: ctx.klass.id,
      period_start: vnDate(0),
      period_end: vnDate(30),
      due_date: vnDate(10),
      total_amount: 3_200_000,
      ...extra,
    });
  expect(res.status).toBe(201);
  return res.body.data;
}

const pay = (token: string, invoiceId: string, body: object, key?: string) => {
  const req = api().post(`/api/v1/invoices/${invoiceId}/payments`).set(bearer(token));
  if (key) req.set('Idempotency-Key', key);
  return req.send({ method: 'cash', ...body });
};

describe('POST /invoices', () => {
  it('creates a manual invoice with an HD code from the period month', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx, { note: 'Phí tài liệu' });
    const yymm = `${vnDate(0).slice(2, 4)}${vnDate(0).slice(5, 7)}`;
    expect(inv).toMatchObject({
      code: `HD-${yymm}-0001`,
      student: { id: ctx.student.id, code: ctx.student.code },
      class: { id: ctx.klass.id, name: 'Toán 9A' },
      total_amount: 3_200_000,
      paid_amount: 0,
      balance: 3_200_000,
      status: 'unpaid',
      source: 'manual',
      note: 'Phí tài liệu',
      payments: [],
    });
    expect((await newInvoice(ctx)).code).toBe(`HD-${yymm}-0002`);
  });

  it('one invoice per enrollment per period (409 INVOICE_PERIOD_EXISTS)', async () => {
    const ctx = await setup();
    await newInvoice(ctx, { enrollment_id: ctx.enrollment.id });
    const res = await api()
      .post('/api/v1/invoices')
      .set(bearer(ctx.staff.token))
      .send({
        student_id: ctx.student.id,
        class_id: ctx.klass.id,
        enrollment_id: ctx.enrollment.id,
        period_start: vnDate(0),
        period_end: vnDate(30),
        due_date: vnDate(10),
        total_amount: 1_000_000,
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVOICE_PERIOD_EXISTS');
  });

  it('rejects a class the student is not enrolled in, and a foreign enrollment', async () => {
    const ctx = await setup();
    const other = await createClass(ctx.q3.id, 'Văn 9A');
    const notIn = await api()
      .post('/api/v1/invoices')
      .set(bearer(ctx.staff.token))
      .send({
        student_id: ctx.student.id,
        class_id: other.id,
        period_start: vnDate(0),
        period_end: vnDate(0),
        due_date: vnDate(0),
        total_amount: 100_000,
      });
    expect(notIn.status).toBe(422);
    expect(notIn.body.error.code).toBe('STUDENT_NOT_IN_CLASS');

    const b = await createEnrolledStudent(ctx.q3.id, ctx.klass.id, 'Lê Văn Bình');
    const foreign = await api()
      .post('/api/v1/invoices')
      .set(bearer(ctx.staff.token))
      .send({
        student_id: ctx.student.id,
        class_id: ctx.klass.id,
        enrollment_id: b.enrollment.id,
        period_start: vnDate(0),
        period_end: vnDate(0),
        due_date: vnDate(0),
        total_amount: 100_000,
      });
    expect(foreign.status).toBe(422);
    expect(foreign.body.error.code).toBe('ENROLLMENT_NOT_FOUND');
  });

  it('period_end before period_start -> 422', async () => {
    const ctx = await setup();
    const res = await api()
      .post('/api/v1/invoices')
      .set(bearer(ctx.staff.token))
      .send({
        student_id: ctx.student.id,
        class_id: ctx.klass.id,
        period_start: vnDate(5),
        period_end: vnDate(0),
        due_date: vnDate(0),
        total_amount: 100_000,
      });
    expect(res.status).toBe(422);
    expect(res.body.error.field).toBe('period_end');
  });
});

describe('payments', () => {
  it('1.6M on a 3.2M invoice -> partial; the rest -> paid', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);

    const first = await pay(ctx.staff.token, inv.id, { amount: 1_600_000 });
    expect(first.status).toBe(201);
    const yymm = `${vnDate(0).slice(2, 4)}${vnDate(0).slice(5, 7)}`;
    expect(first.body.data).toMatchObject({
      receipt_no: `PT-${yymm}-0001`,
      amount: 1_600_000,
      method: 'cash',
      paid_on: vnDate(0),
      collected_by: { id: ctx.staff.id },
      voided_at: null,
      invoice: { id: inv.id, paid_amount: 1_600_000, balance: 1_600_000, status: 'partial' },
    });

    const second = await pay(ctx.staff.token, inv.id, { amount: 1_600_000, method: 'transfer' });
    expect(second.body.data.invoice).toMatchObject({ status: 'paid', balance: 0 });

    const detail = await api().get(`/api/v1/invoices/${inv.id}`).set(bearer(ctx.staff.token));
    expect(detail.body.data.payments.map((p: { amount: number }) => p.amount)).toEqual([
      1_600_000, 1_600_000,
    ]);
  });

  it('cannot collect more than the balance (409 PAYMENT_EXCEEDS_BALANCE with the balance)', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    await pay(ctx.staff.token, inv.id, { amount: 1_600_000 });

    const res = await pay(ctx.staff.token, inv.id, { amount: 2_000_000 });
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'PAYMENT_EXCEEDS_BALANCE',
      message: 'Vượt số còn thiếu 1.600.000đ. Nhập tối đa 1.600.000đ.',
      field: 'amount',
      balance: 1_600_000,
    });
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('cannot collect on a cancelled invoice (409 INVOICE_CANCELLED)', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    await api()
      .post(`/api/v1/invoices/${inv.id}/cancel`)
      .set(bearer(ctx.admin.token))
      .send({ reason: 'Ghi nhầm' });

    const res = await pay(ctx.staff.token, inv.id, { amount: 100_000 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVOICE_CANCELLED');
  });

  it('paid_on cannot be in the future', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const res = await pay(ctx.staff.token, inv.id, { amount: 100_000, paid_on: vnDate(1) });
    expect(res.status).toBe(422);
    expect(res.body.error.field).toBe('paid_on');
  });

  it('replaying the same Idempotency-Key records one payment', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const a = await pay(ctx.staff.token, inv.id, { amount: 500_000 }, 'pay-1');
    const b = await pay(ctx.staff.token, inv.id, { amount: 500_000 }, 'pay-1');
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('admin voids a payment: the invoice goes back and an audit row is written', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    await pay(ctx.staff.token, inv.id, { amount: 1_600_000 });
    const second = await pay(ctx.staff.token, inv.id, { amount: 1_600_000 });

    const res = await api()
      .post(`/api/v1/payments/${second.body.data.id}/void`)
      .set(bearer(ctx.admin.token))
      .send({ reason: 'Thu nhầm học viên' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      void_reason: 'Thu nhầm học viên',
      voided_by: { id: ctx.admin.id },
      invoice: { status: 'partial', paid_amount: 1_600_000, balance: 1_600_000 },
    });

    const logs = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, second.body.data.id));
    expect(logs).toMatchObject([
      {
        action: 'payment.void',
        actorId: ctx.admin.id,
        oldValue: { amount: 1_600_000, invoice_id: inv.id },
        newValue: { void_reason: 'Thu nhầm học viên' },
      },
    ]);
  });

  it('a voided payment cannot change again (409 PAYMENT_IMMUTABLE)', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const p = await pay(ctx.staff.token, inv.id, { amount: 100_000 });
    const url = `/api/v1/payments/${p.body.data.id}/void`;
    await api().post(url).set(bearer(ctx.admin.token)).send({ reason: 'Sai' });
    const again = await api().post(url).set(bearer(ctx.admin.token)).send({ reason: 'Sai nữa' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PAYMENT_IMMUTABLE');
  });

  it('void requires a reason and is admin only', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const p = await pay(ctx.staff.token, inv.id, { amount: 100_000 });
    const url = `/api/v1/payments/${p.body.data.id}/void`;
    expect((await api().post(url).set(bearer(ctx.staff.token)).send({ reason: 'x' })).status).toBe(
      403,
    );
    const noReason = await api().post(url).set(bearer(ctx.admin.token)).send({ reason: ' ' });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.field).toBe('reason');
  });
});

describe('cancel / update invoice', () => {
  it('cannot cancel an invoice with payments (409 INVOICE_HAS_PAYMENTS); can after voiding', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const p = await pay(ctx.staff.token, inv.id, { amount: 100_000 });
    const cancel = () =>
      api()
        .post(`/api/v1/invoices/${inv.id}/cancel`)
        .set(bearer(ctx.admin.token))
        .send({ reason: 'Học viên nghỉ' });

    const blocked = await cancel();
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('INVOICE_HAS_PAYMENTS');

    await api()
      .post(`/api/v1/payments/${p.body.data.id}/void`)
      .set(bearer(ctx.admin.token))
      .send({ reason: 'Hoàn tiền' });
    const ok = await cancel();
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({
      status: 'cancelled',
      cancel_reason: 'Học viên nghỉ',
      balance: 0,
    });

    const twice = await cancel();
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('INVOICE_CANCELLED');
  });

  it('cancel is admin only', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const res = await api()
      .post(`/api/v1/invoices/${inv.id}/cancel`)
      .set(bearer(ctx.staff.token))
      .send({ reason: 'x' });
    expect(res.status).toBe(403);
  });

  it('PATCH changes due date and note; status follows the due date', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const res = await api()
      .patch(`/api/v1/invoices/${inv.id}`)
      .set(bearer(ctx.staff.token))
      .send({ due_date: vnDate(-1), note: 'Phụ huynh hẹn cuối tuần' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      due_date: vnDate(-1),
      note: 'Phụ huynh hẹn cuối tuần',
      status: 'overdue',
    });

    await api()
      .post(`/api/v1/invoices/${inv.id}/cancel`)
      .set(bearer(ctx.admin.token))
      .send({ reason: 'x' });
    const cancelled = await api()
      .patch(`/api/v1/invoices/${inv.id}`)
      .set(bearer(ctx.staff.token))
      .send({ note: 'y' });
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.error.code).toBe('INVOICE_CANCELLED');
  });
});

describe('overdue', () => {
  it('one day past the due date the mark-overdue job makes the invoice overdue', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx, { due_date: vnDate(0) });
    await pay(ctx.staff.token, inv.id, { amount: 1_000_000 });
    // simulate the calendar moving on: the due date passes without any write to the invoice
    await db.execute(sql`ALTER TABLE core.invoices DISABLE TRIGGER invoices_status`);
    await db
      .update(invoices)
      .set({ dueDate: vnDate(-1) })
      .where(eq(invoices.id, inv.id));
    await db.execute(sql`ALTER TABLE core.invoices ENABLE TRIGGER invoices_status`);
    const [before] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(before!.status).toBe('partial');

    expect(await runMarkOverdue()).toBe(1);
    const [after] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
    expect(after!.status).toBe('overdue');
    expect(await runMarkOverdue()).toBe(0);
  });

  it('not overdue on the due date itself', async () => {
    const ctx = await setup();
    await newInvoice(ctx, { due_date: vnDate(0) });
    expect(await runMarkOverdue()).toBe(0);
  });
});

describe('GET /invoices, /invoices/summary', () => {
  it('orders by what needs action first and filters by status / class / branch', async () => {
    const ctx = await setup();
    const unpaid = await newInvoice(ctx, { due_date: vnDate(5) });
    const paid = await newInvoice(ctx, { due_date: vnDate(1), total_amount: 500_000 });
    await pay(ctx.staff.token, paid.id, { amount: 500_000 });
    const partial = await newInvoice(ctx, { due_date: vnDate(9) });
    await pay(ctx.staff.token, partial.id, { amount: 200_000 });
    const overdue = await newInvoice(ctx, { due_date: vnDate(-3) });
    // another branch: hidden from the q3 staff
    const q7Class = await createClass(ctx.q7.id, 'Anh 6');
    const q7 = await createEnrolledStudent(ctx.q7.id, q7Class.id, 'Phạm Thu');
    await api()
      .post('/api/v1/invoices')
      .set(bearer(ctx.admin.token))
      .send({
        student_id: q7.student.id,
        class_id: q7Class.id,
        period_start: vnDate(0),
        period_end: vnDate(0),
        due_date: vnDate(0),
        total_amount: 700_000,
      });

    const list = await api().get('/api/v1/invoices').set(bearer(ctx.staff.token));
    expect(list.status).toBe(200);
    expect(list.body.meta).toEqual({ page: 1, page_size: 20, total: 4 });
    expect(list.body.data.map((i: { id: string }) => i.id)).toEqual([
      overdue.id,
      partial.id,
      unpaid.id,
      paid.id,
    ]);

    const owing = await api()
      .get('/api/v1/invoices?status=overdue,partial')
      .set(bearer(ctx.staff.token));
    expect(owing.body.data.map((i: { status: string }) => i.status)).toEqual([
      'overdue',
      'partial',
    ]);

    const all = await api().get('/api/v1/invoices').set(bearer(ctx.admin.token));
    expect(all.body.meta.total).toBe(5);
    const byClass = await api()
      .get(`/api/v1/invoices?class_id=${q7Class.id}`)
      .set(bearer(ctx.admin.token));
    expect(byClass.body.meta.total).toBe(1);
    const byBranch = await api()
      .get(`/api/v1/invoices?branch_id=${ctx.q7.id}`)
      .set(bearer(ctx.admin.token));
    expect(byBranch.body.meta.total).toBe(1);
    const foreign = await api()
      .get(`/api/v1/invoices?branch_id=${ctx.q7.id}`)
      .set(bearer(ctx.staff.token));
    expect(foreign.status).toBe(403);

    const summary = await api().get('/api/v1/invoices/summary').set(bearer(ctx.staff.token));
    expect(summary.body.data).toEqual([
      { status: 'unpaid', count: 1, total_amount: 3_200_000, paid_amount: 0, balance: 3_200_000 },
      {
        status: 'partial',
        count: 1,
        total_amount: 3_200_000,
        paid_amount: 200_000,
        balance: 3_000_000,
      },
      { status: 'overdue', count: 1, total_amount: 3_200_000, paid_amount: 0, balance: 3_200_000 },
      { status: 'paid', count: 1, total_amount: 500_000, paid_amount: 500_000, balance: 0 },
      { status: 'cancelled', count: 0, total_amount: 0, paid_amount: 0, balance: 0 },
    ]);
  });

  it('teachers have no access; staff of another branch get 404 on the invoice', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    expect((await api().get('/api/v1/invoices').set(bearer(ctx.teacher.token))).status).toBe(403);
    const res = await api().get(`/api/v1/invoices/${inv.id}`).set(bearer(ctx.otherStaff.token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('INVOICE_NOT_FOUND');
    const payRes = await pay(ctx.otherStaff.token, inv.id, { amount: 100_000 });
    expect(payRes.status).toBe(404);
  });
});

describe('GET /students/{id}/invoices', () => {
  it('lists the student invoices, newest period first, with the fee status', async () => {
    const ctx = await setup();
    const older = await newInvoice(ctx, {
      period_start: vnDate(-40),
      period_end: vnDate(-10),
      due_date: vnDate(-30),
    });
    const newer = await newInvoice(ctx);
    const res = await api()
      .get(`/api/v1/students/${ctx.student.id}/invoices`)
      .set(bearer(ctx.staff.token));
    expect(res.status).toBe(200);
    expect(res.body.data.map((i: { id: string }) => i.id)).toEqual([newer.id, older.id]);
    expect(res.body.fee).toMatchObject({
      status: 'overdue',
      outstanding: 6_400_000,
      paid_total: 0,
    });

    const teacher = await api()
      .get(`/api/v1/students/${ctx.student.id}/invoices`)
      .set(bearer(ctx.teacher.token));
    expect(teacher.status).toBe(403);
  });
});

describe('GET /payments/{id}/receipt', () => {
  it('renders an A5 PDF by default and a PNG on request', async () => {
    const ctx = await setup();
    await db.update(classes).set({ feeAmount: 3_200_000 }).where(eq(classes.id, ctx.klass.id));
    const inv = await newInvoice(ctx);
    const p = await pay(ctx.staff.token, inv.id, { amount: 1_600_000, note: 'Mẹ đóng' });
    const url = `/api/v1/payments/${p.body.data.id}/receipt`;

    const pdf = await api()
      .get(url)
      .set(bearer(ctx.staff.token))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain(`${p.body.data.receipt_no}.pdf`);
    const pdfText = (pdf.body as Buffer).toString('latin1');
    expect(pdfText.startsWith('%PDF')).toBe(true);
    // A5 = 419.53 x 595.28 pt
    expect(pdfText).toMatch(/MediaBox \[0 0 419\.53 595\.28\]/);

    const png = await api()
      .get(`${url}?format=png`)
      .set(bearer(ctx.staff.token))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(png.status).toBe(200);
    expect(png.headers['content-type']).toBe('image/png');
    const buf = png.body as Buffer;
    expect(buf.subarray(1, 4).toString()).toBe('PNG');
    // A5 at 2x: width / height read from the IHDR chunk
    expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([839, 1191]);
  });

  it('hidden from teachers and other branches', async () => {
    const ctx = await setup();
    const inv = await newInvoice(ctx);
    const p = await pay(ctx.staff.token, inv.id, { amount: 100_000 });
    const url = `/api/v1/payments/${p.body.data.id}/receipt`;
    expect((await api().get(url).set(bearer(ctx.teacher.token))).status).toBe(403);
    const other = await api().get(url).set(bearer(ctx.otherStaff.token));
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe('PAYMENT_NOT_FOUND');
  });
});
