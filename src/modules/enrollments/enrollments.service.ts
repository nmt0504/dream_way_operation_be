import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { db } from '../../db';
import { classes, enrollments, settings, students } from '../../db/schema';
import { withActor } from '../../db/tx';
import { AppError, notFoundError } from '../../lib/app-error';
import { visibleClasses } from '../../lib/branch-scope';
import { todayVN } from '../../lib/dates';
import type { AuthUser } from '../../middlewares/authenticate';
import { classNotFound } from '../classes/classes.service';
import { createFirstInvoice } from '../invoices/invoices.generator';
import {
  assertStudentVisible,
  insertStudent,
  linkGuardians,
  refreshSearchText,
} from '../students/students.service';
import type { createEnrollmentBody, updateEnrollmentBody } from './enrollments.schemas';

type EnrollmentRow = typeof enrollments.$inferSelect;

const enrollmentDto = (e: EnrollmentRow) => ({
  id: e.id,
  class_id: e.classId,
  student_id: e.studentId,
  start_date: e.startDate,
  end_date: e.endDate,
  status: e.status,
  created_at: e.createdAt,
});

/**
 * Enrolls an existing student, or creates the student + guardians and enrolls them in one
 * transaction: any failure rolls back everything, including the HV code. [ĐC-5]
 * Phase 3: with settings.auto_invoice_on_enroll it also creates the first invoice in the same
 * transaction (`invoice` is null otherwise, or when the class fee is 0).
 */
export async function createEnrollment(user: AuthUser, body: z.infer<typeof createEnrollmentBody>) {
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, body.class_id), visibleClasses(user)));
  if (!cls) throw classNotFound();
  if (cls.status === 'closed') {
    throw new AppError(409, 'CLASS_CLOSED', 'Lớp đã đóng, không ghi danh thêm được', 'class_id');
  }
  if (body.student_id) {
    const student = await assertStudentVisible(user, body.student_id);
    if (student.status === 'left') {
      throw new AppError(
        409,
        'STUDENT_LEFT',
        'Học viên đã nghỉ. Chuyển học viên về trạng thái đang học trước khi ghi danh.',
        'student_id',
      );
    }
  }

  return withActor(user.id, async (tx) => {
    let studentId = body.student_id;
    if (!studentId) {
      const created = await insertStudent(tx, {
        // a new student is managed by the branch of the class
        branchId: cls.branchId,
        fullName: body.student!.full_name,
        dob: body.student!.dob,
        phone: body.student!.phone,
      });
      studentId = created.id;
      await linkGuardians(tx, studentId, body.guardians ?? []);
    }

    const [row] = await tx
      .insert(enrollments)
      .values({ studentId, classId: cls.id, startDate: body.start_date ?? todayVN() })
      .returning();
    await refreshSearchText(tx, [studentId]);

    const [config] = await tx.select({ settings: settings.settings }).from(settings);
    const invoice = config?.settings.auto_invoice_on_enroll
      ? await createFirstInvoice(tx, row!, cls, user.id)
      : null;

    const [student] = await tx
      .select({ id: students.id, code: students.code, full_name: students.fullName })
      .from(students)
      .where(eq(students.id, studentId));
    return {
      ...enrollmentDto(row!),
      student: student!,
      invoice: invoice && {
        id: invoice.id,
        code: invoice.code,
        period_start: invoice.periodStart,
        period_end: invoice.periodEnd,
        due_date: invoice.dueDate,
        total_amount: invoice.totalAmount,
        status: invoice.status,
      },
    };
  });
}

// Pausing / ending stops future invoices (generate-invoices only bills active enrollments); the
// current period's invoice is kept for staff to handle by hand.
export async function updateEnrollment(
  user: AuthUser,
  id: string,
  body: z.infer<typeof updateEnrollmentBody>,
) {
  const [current] = await db
    .select(getTableColumns(enrollments))
    .from(enrollments)
    .innerJoin(classes, eq(classes.id, enrollments.classId))
    .where(and(eq(enrollments.id, id), visibleClasses(user)));
  if (!current) throw notFoundError('ENROLLMENT_NOT_FOUND', 'Không tìm thấy ghi danh');
  if (current.status === 'ended') {
    throw new AppError(
      409,
      'ENROLLMENT_ENDED',
      'Ghi danh đã kết thúc, không đổi được nữa',
      'status',
    );
  }

  return withActor(user.id, async (tx) => {
    const [row] = await tx
      .update(enrollments)
      .set({
        status: body.status,
        endDate:
          body.status === 'ended'
            ? (body.end_date ?? sql`greatest(${enrollments.startDate}, ${todayVN()}::date)`)
            : undefined,
      })
      .where(eq(enrollments.id, id))
      .returning();
    // ended enrollments drop the class name from students.search_text
    await refreshSearchText(tx, [current.studentId]);
    return enrollmentDto(row!);
  });
}
