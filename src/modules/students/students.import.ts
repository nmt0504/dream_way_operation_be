import { asc, eq, inArray } from 'drizzle-orm';
import ExcelJS from 'exceljs';

import { db } from '../../db';
import {
  branches,
  classes,
  enrollments,
  guardians,
  studentGuardians,
  students,
} from '../../db/schema';
import { withActor } from '../../db/tx';
import { AppError } from '../../lib/app-error';
import { branchScope } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import { normalizeSearch } from '../../lib/search-text';
import type { AuthUser } from '../../middlewares/authenticate';
import { insertStudent, refreshSearchText } from './students.service';

// Template columns, in order. A trailing "*" in the header (required marker) is ignored.
export const IMPORT_COLUMNS = [
  { key: 'full_name', header: 'Họ tên' },
  { key: 'dob', header: 'Ngày sinh' },
  { key: 'phone', header: 'SĐT học viên' },
  { key: 'guardian_name', header: 'Tên phụ huynh' },
  { key: 'guardian_phone', header: 'SĐT phụ huynh' },
  { key: 'relation', header: 'Quan hệ' },
  { key: 'class', header: 'Lớp' },
  { key: 'start_date', header: 'Ngày bắt đầu học' },
] as const;
type ColumnKey = (typeof IMPORT_COLUMNS)[number]['key'];

const MAX_ROWS = 2000;
const PHONE_RE = /^0[0-9]{9}$/;

type RowError = { field: ColumnKey; message: string };
type ParsedRow = {
  row: number;
  fullName: string;
  dob: string | null;
  phone: string | null;
  guardianName: string;
  guardianPhone: string;
  relation: string | null;
  classId: string | null;
  startDate: string | null;
  errors: RowError[];
};

const invalidTemplate = (message: string) =>
  new AppError(422, 'IMPORT_INVALID_TEMPLATE', message, 'file');

const normalizeHeader = (v: string) => v.replace(/\*/g, '').trim().toLowerCase().normalize('NFC');
const normalizeName = (v: string) => v.trim().toLowerCase().normalize('NFC');

export function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  // date cells are UTC midnight of the date typed in Excel
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const v = value as unknown as Record<string, unknown>;
    if (Array.isArray(v.richText))
      return (v.richText as { text: string }[])
        .map((t) => t.text)
        .join('')
        .trim();
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text).trim();
    return '';
  }
  return String(value).trim();
}

// Excel drops the leading 0 of phone numbers typed as numbers
function phoneText(value: ExcelJS.CellValue): string {
  const text = cellText(value).replace(/[\s.-]/g, '');
  return /^[1-9][0-9]{8}$/.test(text) ? `0${text}` : text;
}

// Accepts dd/mm/yyyy, d/m/yyyy or yyyy-mm-dd; returns yyyy-mm-dd or undefined when invalid
export function parseDate(text: string): string | undefined {
  let y: number, m: number, d: number;
  const vn = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (vn) [d, m, y] = [Number(vn[1]), Number(vn[2]), Number(vn[3])];
  else if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d)
    return undefined;
  return date.toISOString().slice(0, 10);
}

async function readRows(file: Buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file as unknown as ArrayBuffer);
  } catch {
    throw invalidTemplate('File không phải Excel (.xlsx) hợp lệ');
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) throw invalidTemplate('File không có sheet nào');

  const header = sheet.getRow(1);
  const headerOk = IMPORT_COLUMNS.every(
    (c, i) => normalizeHeader(cellText(header.getCell(i + 1).value)) === normalizeHeader(c.header),
  );
  if (!headerOk) {
    throw invalidTemplate(
      `Sai mẫu: dòng 1 phải là các cột ${IMPORT_COLUMNS.map((c) => `"${c.header}"`).join(', ')}`,
    );
  }

  const rows: { row: number; cells: ExcelJS.CellValue[] }[] = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const cells = IMPORT_COLUMNS.map((_, i) => sheet.getRow(r).getCell(i + 1).value);
    if (cells.every((c) => cellText(c) === '')) continue;
    rows.push({ row: r, cells });
  }
  if (!rows.length) throw invalidTemplate('File không có dòng dữ liệu nào');
  if (rows.length > MAX_ROWS) throw invalidTemplate(`Tối đa ${MAX_ROWS} dòng mỗi lần nhập`);
  return rows;
}

async function validateRows(branchId: string, raw: Awaited<ReturnType<typeof readRows>>) {
  const branchClasses = await db
    .select({ id: classes.id, name: classes.name, status: classes.status })
    .from(classes)
    .where(eq(classes.branchId, branchId));
  const classByName = new Map(branchClasses.map((c) => [normalizeName(c.name), c]));

  const parsed: ParsedRow[] = raw.map(({ row, cells }) => {
    const [fullName, dob, phone, guardianName, guardianPhone, relation, className, startDate] = [
      cellText(cells[0]!),
      cellText(cells[1]!),
      phoneText(cells[2]!),
      cellText(cells[3]!),
      phoneText(cells[4]!),
      cellText(cells[5]!),
      cellText(cells[6]!),
      cellText(cells[7]!),
    ];
    const errors: RowError[] = [];
    const out: ParsedRow = {
      row,
      fullName,
      dob: null,
      phone: phone || null,
      guardianName,
      guardianPhone,
      relation: relation || null,
      classId: null,
      startDate: null,
      errors,
    };

    if (!fullName) errors.push({ field: 'full_name', message: 'Thiếu họ tên' });
    else if (fullName.length > 100)
      errors.push({ field: 'full_name', message: 'Họ tên tối đa 100 ký tự' });
    if (dob) {
      out.dob = parseDate(dob) ?? null;
      if (!out.dob) errors.push({ field: 'dob', message: 'Ngày sinh không hợp lệ (dd/mm/yyyy)' });
    }
    if (phone && !PHONE_RE.test(phone)) {
      errors.push({ field: 'phone', message: 'SĐT học viên phải gồm 10 chữ số, bắt đầu bằng 0' });
    }
    if (!guardianName) errors.push({ field: 'guardian_name', message: 'Thiếu tên phụ huynh' });
    if (!guardianPhone) errors.push({ field: 'guardian_phone', message: 'Thiếu SĐT phụ huynh' });
    else if (!PHONE_RE.test(guardianPhone)) {
      errors.push({
        field: 'guardian_phone',
        message: 'SĐT phụ huynh phải gồm 10 chữ số, bắt đầu bằng 0',
      });
    }
    if (className) {
      const cls = classByName.get(normalizeName(className));
      if (!cls) errors.push({ field: 'class', message: `Không có lớp "${className}" ở cơ sở này` });
      else if (cls.status === 'closed')
        errors.push({ field: 'class', message: `Lớp "${className}" đã đóng` });
      else out.classId = cls.id;
    }
    if (startDate && !className) {
      errors.push({ field: 'start_date', message: 'Chỉ nhập ngày bắt đầu học khi có lớp' });
    } else if (startDate) {
      out.startDate = parseDate(startDate) ?? null;
      if (!out.startDate)
        errors.push({ field: 'start_date', message: 'Ngày bắt đầu học không hợp lệ (dd/mm/yyyy)' });
    }
    return out;
  });

  // Same student twice: same name + same guardian phone, in the file or already in the DB
  const key = (name: string, phone: string) => `${normalizeSearch(name)}|${phone}`;
  const phones = [...new Set(parsed.map((r) => r.guardianPhone).filter((p) => PHONE_RE.test(p)))];
  const existing = phones.length
    ? await db
        .select({ name: students.fullName, phone: guardians.phone, code: students.code })
        .from(studentGuardians)
        .innerJoin(students, eq(students.id, studentGuardians.studentId))
        .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
        .where(inArray(guardians.phone, phones))
    : [];
  const existingCode = new Map(existing.map((e) => [key(e.name, e.phone), e.code]));
  const firstRow = new Map<string, number>();
  for (const r of parsed) {
    if (!r.fullName || !r.guardianPhone) continue;
    const k = key(r.fullName, r.guardianPhone);
    const code = existingCode.get(k);
    if (code) {
      r.errors.push({
        field: 'full_name',
        message: `Đã có học viên ${code} cùng tên và SĐT phụ huynh`,
      });
    } else if (firstRow.has(k)) {
      r.errors.push({ field: 'full_name', message: `Trùng với dòng ${firstRow.get(k)}` });
    } else {
      firstRow.set(k, r.row);
    }
  }
  return parsed;
}

async function writeRows(user: AuthUser, branchId: string, rows: ParsedRow[]) {
  return withActor(user.id, async (tx) => {
    // Guardians are reused by phone (oldest record wins when several share a phone)
    const phones = [...new Set(rows.map((r) => r.guardianPhone))];
    const known = await tx
      .select({ id: guardians.id, phone: guardians.phone })
      .from(guardians)
      .where(inArray(guardians.phone, phones))
      .orderBy(asc(guardians.createdAt));
    const guardianByPhone = new Map<string, string>();
    for (const g of known) if (!guardianByPhone.has(g.phone)) guardianByPhone.set(g.phone, g.id);

    const today = todayVN();
    const created: { row: number; student_id: string; code: string }[] = [];
    for (const r of rows) {
      let guardianId = guardianByPhone.get(r.guardianPhone);
      if (!guardianId) {
        const [g] = await tx
          .insert(guardians)
          .values({ fullName: r.guardianName, phone: r.guardianPhone })
          .returning({ id: guardians.id });
        guardianId = g!.id;
        guardianByPhone.set(r.guardianPhone, guardianId);
      }
      const s = await insertStudent(tx, {
        branchId,
        fullName: r.fullName,
        dob: r.dob,
        phone: r.phone,
      });
      await tx
        .insert(studentGuardians)
        .values({ studentId: s.id, guardianId, relation: r.relation, isPrimary: true });
      if (r.classId) {
        await tx
          .insert(enrollments)
          .values({ studentId: s.id, classId: r.classId, startDate: r.startDate ?? today });
      }
      created.push({ row: r.row, student_id: s.id, code: s.code });
    }
    await refreshSearchText(
      tx,
      created.map((c) => c.student_id),
    );
    return created;
  });
}

/** dry_run validates only; a real run writes every row in one transaction, or nothing. */
export async function importStudents(
  user: AuthUser,
  branchId: string,
  dryRun: boolean,
  file: Buffer | undefined,
) {
  branchScope(user, branchId);
  if (!file) throw new AppError(400, 'VALIDATION_ERROR', 'Chưa chọn file Excel', 'file');
  const [branch] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(eq(branches.id, branchId));
  if (!branch) throw new AppError(422, 'BRANCH_NOT_FOUND', 'Cơ sở không tồn tại', 'branch_id');

  const parsed = await validateRows(branchId, await readRows(file));
  const errorRows = parsed
    .filter((r) => r.errors.length)
    .map((r) => ({ row: r.row, errors: r.errors }));

  if (dryRun) {
    return {
      status: 200,
      body: {
        data: {
          dry_run: true,
          total_rows: parsed.length,
          valid_rows: parsed.length - errorRows.length,
          error_rows: errorRows.length,
          rows: errorRows,
        },
      },
    };
  }
  if (errorRows.length) {
    throw new AppError(
      422,
      'IMPORT_ROW_ERRORS',
      `Có ${errorRows.length} dòng lỗi, chưa nhập học viên nào. Sửa file rồi nhập lại.`,
      'file',
      { rows: errorRows },
    );
  }
  const created = await writeRows(user, branchId, parsed);
  return {
    status: 201,
    body: { data: { dry_run: false, total_rows: parsed.length, created } },
  };
}
