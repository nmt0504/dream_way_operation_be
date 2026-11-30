import { performance } from 'node:perf_hooks';

import ExcelJS from 'exceljs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { enrollments, guardians, students } from '../../src/db/schema';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createUser,
  importFile,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const klass = await createClass(q3.id, 'Toán 9A');
  return { q3, staff, klass };
}

const upload = (token: string, branchId: string, file: Buffer, dryRun?: boolean) =>
  api()
    .post(`/api/v1/students/import?branch_id=${branchId}${dryRun ? '&dry_run=true' : ''}`)
    .set(bearer(token))
    .attach('file', file, 'hoc-vien.xlsx');

describe('POST /students/import', () => {
  it('dry run reports errors per row and field, and writes nothing', async () => {
    const { q3, staff } = await setup();
    const file = await importFile([
      [
        'Nguyễn Minh Anh',
        '04/05/2012',
        '',
        'Trần Thị Hoa',
        '0912000002',
        'Mẹ',
        'Toán 9A',
        '05/01/2026',
      ],
      ['', '31/02/2012', '123', 'Lê Hoa', '0912000003', '', 'Lớp không có', ''],
      ['Phạm Bảo', '', '', '', 912000004, '', '', '01/01/2026'],
      ['Nguyễn Minh Anh', '', '', 'Trần Thị Hoa', '0912000002', '', '', ''],
    ]);

    const res = await upload(staff.token, q3.id, file, true);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      dry_run: true,
      total_rows: 4,
      valid_rows: 1,
      error_rows: 3,
    });
    const byRow = Object.fromEntries(
      res.body.data.rows.map((r: { row: number; errors: { field: string }[] }) => [
        r.row,
        r.errors.map((e) => e.field),
      ]),
    );
    expect(byRow).toEqual({
      3: ['full_name', 'dob', 'phone', 'class'],
      // 912000004 typed as a number in Excel gets its leading 0 back, so only the name is missing
      4: ['guardian_name', 'start_date'],
      5: ['full_name'],
    });
    expect(await db.select().from(students)).toHaveLength(0);
  });

  it('real run with row errors -> 422 IMPORT_ROW_ERRORS and nothing is written', async () => {
    const { q3, staff } = await setup();
    const file = await importFile([
      ['Nguyễn Minh Anh', '', '', 'Trần Thị Hoa', '0912000002', '', '', ''],
      ['', '', '', 'Lê Hoa', '0912000003', '', '', ''],
    ]);
    const res = await upload(staff.token, q3.id, file);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_ROW_ERRORS');
    expect(res.body.error.rows).toEqual([
      { row: 3, errors: [{ field: 'full_name', message: 'Thiếu họ tên' }] },
    ]);
    expect(await db.select().from(students)).toHaveLength(0);
  });

  it('wrong template or not an Excel file -> 422 IMPORT_INVALID_TEMPLATE', async () => {
    const { q3, staff } = await setup();
    const wrongHeader = await importFile([['A']], ['Tên', 'SĐT']);
    const res = await upload(staff.token, q3.id, wrongHeader);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IMPORT_INVALID_TEMPLATE');

    const notExcel = await upload(staff.token, q3.id, Buffer.from('ho ten,sdt\n'));
    expect(notExcel.body.error.code).toBe('IMPORT_INVALID_TEMPLATE');

    const missing = await api()
      .post(`/api/v1/students/import?branch_id=${q3.id}`)
      .set(bearer(staff.token));
    expect(missing.status).toBe(400);
    expect(missing.body.error.field).toBe('file');
  });

  it('imports 500 students: consecutive unique codes, shared guardians, enrollments; search < 150ms', async () => {
    const { q3, staff } = await setup();
    const rows = Array.from({ length: 500 }, (_, i) => [
      i === 0 ? 'Nguyễn Minh Anh' : `Học Viên ${i}`,
      '',
      '',
      `Phụ huynh ${Math.floor(i / 2)}`,
      // two siblings per guardian phone
      `09${String(10_000_000 + Math.floor(i / 2)).padStart(8, '0')}`,
      'Mẹ',
      i % 2 === 0 ? 'Toán 9A' : '',
      '',
    ]);
    const file = await importFile(rows);

    const dry = await upload(staff.token, q3.id, file, true);
    expect(dry.body.data).toMatchObject({ total_rows: 500, error_rows: 0 });

    const res = await upload(staff.token, q3.id, file);
    expect(res.status).toBe(201);
    expect(res.body.data.created).toHaveLength(500);
    const codes = res.body.data.created.map((c: { code: string }) => c.code);
    expect(codes[0]).toBe('HV-0001');
    expect(codes[499]).toBe('HV-0500');
    expect(new Set(codes).size).toBe(500);

    expect(await db.select().from(guardians)).toHaveLength(250);
    expect(await db.select().from(enrollments)).toHaveLength(250);

    const started = performance.now();
    const search = await api().get('/api/v1/students?q=nguyen%20minh').set(bearer(staff.token));
    const elapsed = performance.now() - started;
    expect(search.body.data.map((s: { full_name: string }) => s.full_name)).toEqual([
      'Nguyễn Minh Anh',
    ]);
    expect(elapsed).toBeLessThan(150);

    // importing the same file again is caught row by row
    const again = await upload(staff.token, q3.id, file, true);
    expect(again.body.data.error_rows).toBe(500);
    expect(again.body.data.rows[0].errors[0].message).toBe(
      'Đã có học viên HV-0001 cùng tên và SĐT phụ huynh',
    );
  }, 30_000);

  it('accepts the template published for the frontend (required "*" in headers)', async () => {
    const { q3, staff } = await setup();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile('docs/fe_integration/mau-nhap-hoc-vien.xlsx');
    workbook.worksheets[0]!.addRow([
      'Nguyễn Minh Anh',
      '',
      '',
      'Trần Thị Hoa',
      '0912000002',
      '',
      '',
      '',
    ]);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    const res = await upload(staff.token, q3.id, file, true);
    expect(res.body.data).toMatchObject({ total_rows: 1, error_rows: 0 });
  });

  it('staff cannot import into an unassigned branch', async () => {
    const { staff } = await setup();
    const q7 = await createBranch('Cơ sở Q.7');
    const file = await importFile([['A', '', '', 'B', '0912000002', '', '', '']]);
    const res = await upload(staff.token, q7.id, file);
    expect(res.status).toBe(403);
  });
});
