// What the "Học phí" screens need beyond the base endpoints: period filter, search, totals,
// guardian on the detail panel, payer on the receipt, and the profile fee card.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { enrollments, guardians, studentGuardians } from '../../src/db/schema';
import { insertInvoice } from '../../src/modules/invoices/invoices.generator';
import { studentFee } from '../../src/modules/invoices/student-fee';
import { refreshSearchText } from '../../src/modules/students/students.service';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createEnrolledStudent,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const klass = await createClass(q3.id, 'Toán 9A');
  const a = await createEnrolledStudent(q3.id, klass.id, 'Trần Gia Huy');
  const b = await createEnrolledStudent(q3.id, klass.id, 'Lê Bảo Ngọc');
  await refreshSearchText(db, [a.student.id, b.student.id]);
  return { q3, staff, klass, a, b };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

const invoice = (
  ctx: Ctx,
  who: Ctx['a'],
  periodStart: string,
  dueDate: string,
  totalAmount = 1_000_000,
) =>
  insertInvoice(db, {
    studentId: who.student.id,
    classId: ctx.klass.id,
    enrollmentId: who.enrollment.id,
    periodStart,
    periodEnd: `${periodStart.slice(0, 7)}-28`,
    dueDate,
    totalAmount,
    source: 'auto',
  });

const pay = (ctx: Ctx, id: string, body: object) =>
  api()
    .post(`/api/v1/invoices/${id}/payments`)
    .set(bearer(ctx.staff.token))
    .send({ method: 'cash', ...body });

describe('period filter and totals', () => {
  it('?period=YYYY-MM keeps invoices whose period starts in that month', async () => {
    const ctx = await setup();
    const nov = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10', 1_400_000);
    await invoice(ctx, ctx.b, '2026-11-01', '2026-11-10', 1_200_000);
    await invoice(ctx, ctx.a, '2026-10-01', '2026-10-10');
    await pay(ctx, nov.id, { amount: 700_000 });

    const list = await api().get('/api/v1/invoices?period=2026-11').set(bearer(ctx.staff.token));
    expect(list.body.meta.total).toBe(2);
    expect(
      list.body.data.every((i: { period_start: string }) => i.period_start === '2026-11-01'),
    ).toBe(true);

    const summary = await api()
      .get('/api/v1/invoices/summary?period=2026-11')
      .set(bearer(ctx.staff.token));
    expect(summary.body.totals).toEqual({
      count: 2,
      total_amount: 2_600_000,
      paid_amount: 700_000,
      balance: 1_900_000,
      owing_count: 2,
      owing_students: 2,
    });

    // over every period: student A owes on two invoices but is counted once
    const all = await api().get('/api/v1/invoices/summary').set(bearer(ctx.staff.token));
    expect(all.body.totals).toMatchObject({ owing_count: 3, owing_students: 2 });

    const bad = await api().get('/api/v1/invoices?period=2026-13').set(bearer(ctx.staff.token));
    expect(bad.status).toBe(400);
    expect(bad.body.error.field).toBe('period');
  });

  it('cancelled invoices are left out of the totals', async () => {
    const ctx = await setup();
    const inv = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10');
    const admin = await createUser();
    await api()
      .post(`/api/v1/invoices/${inv.id}/cancel`)
      .set(bearer(admin.token))
      .send({ reason: 'Ghi nhầm' });
    const summary = await api().get('/api/v1/invoices/summary').set(bearer(ctx.staff.token));
    expect(summary.body.totals).toEqual({
      count: 0,
      total_amount: 0,
      paid_amount: 0,
      balance: 0,
      owing_count: 0,
      owing_students: 0,
    });
  });
});

describe('GET /invoices?q=', () => {
  it('finds by student name without diacritics, student code or invoice code', async () => {
    const ctx = await setup();
    const huy = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10');
    const ngoc = await invoice(ctx, ctx.b, '2026-11-01', '2026-11-10');
    const ids = async (q: string) =>
      (
        await api()
          .get(`/api/v1/invoices?q=${encodeURIComponent(q)}`)
          .set(bearer(ctx.staff.token))
      ).body.data.map((i: { id: string }) => i.id);

    expect(await ids('gia huy')).toEqual([huy.id]);
    expect(await ids('Ngọc')).toEqual([ngoc.id]);
    expect(await ids(ctx.b.student.code)).toEqual([ngoc.id]);
    expect(await ids(huy.code.toLowerCase())).toEqual([huy.id]);
    expect(await ids('khong co ai')).toEqual([]);
  });
});

describe('invoice detail: guardian', () => {
  it('returns the primary guardian with phone, or null', async () => {
    const ctx = await setup();
    const inv = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10');
    const url = `/api/v1/invoices/${inv.id}`;
    expect((await api().get(url).set(bearer(ctx.staff.token))).body.data.guardian).toBeNull();

    const [dad, mom] = await db
      .insert(guardians)
      .values([
        { fullName: 'Trần Văn Nam', phone: '0903118551' },
        { fullName: 'Trần Thị Mai', phone: '0903118552' },
      ])
      .returning();
    await db.insert(studentGuardians).values([
      { studentId: ctx.a.student.id, guardianId: dad!.id, relation: 'Bố', isPrimary: false },
      { studentId: ctx.a.student.id, guardianId: mom!.id, relation: 'Mẹ', isPrimary: true },
    ]);
    const res = await api().get(url).set(bearer(ctx.staff.token));
    expect(res.body.data.guardian).toEqual({
      id: mom!.id,
      full_name: 'Trần Thị Mai',
      phone: '0903118552',
      relation: 'Mẹ',
    });
  });
});

describe('payer on the payment and the receipt', () => {
  it('stores payer_name and prints the receipt with it', async () => {
    const ctx = await setup();
    const inv = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10');
    const res = await pay(ctx, inv.id, { amount: 500_000, payer_name: '  Trần Thị Mai (Mẹ) ' });
    expect(res.status).toBe(201);
    expect(res.body.data.payer_name).toBe('Trần Thị Mai (Mẹ)');

    const without = await pay(ctx, inv.id, { amount: 100_000 });
    expect(without.body.data.payer_name).toBeNull();

    const receipt = await api()
      .get(`/api/v1/payments/${res.body.data.id}/receipt?format=png`)
      .set(bearer(ctx.staff.token));
    expect(receipt.status).toBe(200);

    const tooLong = await pay(ctx, inv.id, { amount: 100_000, payer_name: 'x'.repeat(101) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.field).toBe('payer_name');
  });
});

describe('profile fee card', () => {
  it('paid_total and the next period not invoiced yet ("Kỳ tới 10/12")', async () => {
    const ctx = await setup();
    const nov = await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10', 1_600_000);
    await pay(ctx, nov.id, { amount: 1_600_000 });

    expect(await studentFee(ctx.a.student.id, '2026-11-23')).toEqual({
      status: 'paid',
      outstanding: 0,
      paid_total: 1_600_000,
      // createClass: due_day 10; December has no invoice yet, created on 1 December
      next_period: { period_start: '2026-12-01', due_date: '2026-12-10', invoiced: false },
    });
  });

  it('an invoice not due yet comes first; nothing next for a paused enrollment', async () => {
    const ctx = await setup();
    await invoice(ctx, ctx.a, '2026-12-01', '2026-12-10');
    expect((await studentFee(ctx.a.student.id, '2026-12-02')).next_period).toEqual({
      period_start: '2026-12-01',
      due_date: '2026-12-10',
      invoiced: true,
    });

    await db
      .update(enrollments)
      .set({ status: 'paused' })
      .where(eq(enrollments.id, ctx.b.enrollment.id));
    expect((await studentFee(ctx.b.student.id, '2026-12-02')).next_period).toBeNull();
  });

  it('GET /students/{id} and /students/{id}/invoices carry the same fee card', async () => {
    const ctx = await setup();
    await invoice(ctx, ctx.a, '2026-11-01', '2026-11-10');
    const profile = await api()
      .get(`/api/v1/students/${ctx.a.student.id}`)
      .set(bearer(ctx.staff.token));
    const list = await api()
      .get(`/api/v1/students/${ctx.a.student.id}/invoices`)
      .set(bearer(ctx.staff.token));
    expect(profile.body.data.fee).toEqual(list.body.fee);
    expect(Object.keys(list.body.fee).sort()).toEqual([
      'next_period',
      'outstanding',
      'paid_total',
      'status',
    ]);
  });
});
