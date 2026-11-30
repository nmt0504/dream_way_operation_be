import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { enrollments } from '../../src/db/schema';
import {
  api,
  bearer,
  createBranch,
  createClass,
  createTeacher,
  createUser,
  resetDb,
} from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const q7 = await createBranch('Cơ sở Q.7');
  const admin = await createUser();
  const staffQ3 = await createUser({ role: 'staff', branchIds: [q3.id] });
  const staffQ7 = await createUser({ role: 'staff', branchIds: [q7.id] });
  return { q3, q7, admin, staffQ3, staffQ7 };
}

const newStudent = (branchId: string, extra: object = {}) => ({
  branch_id: branchId,
  full_name: 'Nguyễn Minh Anh',
  dob: '2012-05-04',
  phone: '0912000001',
  guardians: [{ full_name: 'Trần Thị Hoa', phone: '0912000002', relation: 'Mẹ' }],
  ...extra,
});

describe('POST /students', () => {
  it('issues consecutive HV codes and makes the first guardian primary', async () => {
    const { q3, staffQ3 } = await setup();
    const a = await api()
      .post('/api/v1/students')
      .set(bearer(staffQ3.token))
      .send(newStudent(q3.id));
    const b = await api()
      .post('/api/v1/students')
      .set(bearer(staffQ3.token))
      .send(newStudent(q3.id, { full_name: 'Lê Văn Bình', guardians: [] }));

    expect(a.status).toBe(201);
    expect([a.body.data.code, b.body.data.code]).toEqual(['HV-0001', 'HV-0002']);
    expect(a.body.data).toMatchObject({
      full_name: 'Nguyễn Minh Anh',
      phone: '0912000001',
      status: 'active',
      branch: { id: q3.id, name: 'Cơ sở Q.3' },
      guardians: [
        { full_name: 'Trần Thị Hoa', phone: '0912000002', relation: 'Mẹ', is_primary: true },
      ],
      enrollments: [],
    });
  });

  it('staff cannot add a student to an unassigned branch (403 BRANCH_NOT_ASSIGNED)', async () => {
    const { q7, staffQ3 } = await setup();
    const res = await api()
      .post('/api/v1/students')
      .set(bearer(staffQ3.token))
      .send(newStudent(q7.id));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BRANCH_NOT_ASSIGNED');
  });
});

describe('student visibility (can_see_student)', () => {
  it('staff of branch A cannot open a student who only studies at branch B', async () => {
    const { q7, admin, staffQ3, staffQ7 } = await setup();
    const classB = await createClass(q7.id, 'Toán 9B');
    const created = await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({ class_id: classB.id, student: { full_name: 'Phạm Bảo' } });
    const id = created.body.data.student.id;

    const hidden = await api().get(`/api/v1/students/${id}`).set(bearer(staffQ3.token));
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('STUDENT_NOT_FOUND');
    expect((await api().get('/api/v1/students').set(bearer(staffQ3.token))).body.meta.total).toBe(
      0,
    );

    expect((await api().get(`/api/v1/students/${id}`).set(bearer(staffQ7.token))).status).toBe(200);
  });

  it('staff sees a student managed by their branch even if they study elsewhere', async () => {
    const { q3, q7, admin, staffQ3 } = await setup();
    const classB = await createClass(q7.id, 'Toán 9B');
    const s = await api().post('/api/v1/students').set(bearer(admin.token)).send(newStudent(q3.id));
    await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({ class_id: classB.id, student_id: s.body.data.id });

    expect(
      (await api().get(`/api/v1/students/${s.body.data.id}`).set(bearer(staffQ3.token))).status,
    ).toBe(200);
  });

  it('teacher sees only students of their classes, without any phone numbers', async () => {
    const { q3, admin } = await setup();
    const teacherUser = await createUser({ role: 'teacher' });
    const teacher = await createTeacher('Cô Lan', { userId: teacherUser.id });
    const own = await createClass(q3.id, 'Toán 9A', [teacher.id]);
    const other = await createClass(q3.id, 'Anh 7');

    const mine = await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({
        class_id: own.id,
        student: { full_name: 'Nguyễn Minh Anh', phone: '0912000001' },
        guardians: [{ full_name: 'Trần Thị Hoa', phone: '0912000002' }],
      });
    const notMine = await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({ class_id: other.id, student: { full_name: 'Lê Văn Bình' } });

    const profile = await api()
      .get(`/api/v1/students/${mine.body.data.student.id}`)
      .set(bearer(teacherUser.token));
    expect(profile.status).toBe(200);
    expect(profile.body.data).not.toHaveProperty('phone');
    expect(profile.body.data.guardians[0]).not.toHaveProperty('phone');
    expect(profile.body.data.guardians[0]).not.toHaveProperty('zalo_id');
    expect(profile.body.data.guardians[0].full_name).toBe('Trần Thị Hoa');

    const list = await api().get('/api/v1/students').set(bearer(teacherUser.token));
    expect(list.body.data.map((s: { full_name: string }) => s.full_name)).toEqual([
      'Nguyễn Minh Anh',
    ]);
    expect(list.body.data[0]).not.toHaveProperty('phone');

    const roster = await api()
      .get(`/api/v1/classes/${own.id}/enrollments`)
      .set(bearer(teacherUser.token));
    expect(roster.body.data[0].student).not.toHaveProperty('phone');

    const hidden = await api()
      .get(`/api/v1/students/${notMine.body.data.student.id}`)
      .set(bearer(teacherUser.token));
    expect(hidden.status).toBe(404);
  });
});

describe('GET /students search', () => {
  it('finds "nguyen minh" without diacritics, also by class, code and guardian phone', async () => {
    const { q3, admin } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A');
    await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({
        class_id: klass.id,
        student: { full_name: 'Nguyễn Minh Anh' },
        guardians: [{ full_name: 'Trần Thị Hoa', phone: '0912000002' }],
      });
    await api()
      .post('/api/v1/students')
      .set(bearer(admin.token))
      .send(newStudent(q3.id, { full_name: 'Lê Văn Bình', guardians: [] }));

    const search = async (q: string) =>
      (
        await api()
          .get(`/api/v1/students?q=${encodeURIComponent(q)}`)
          .set(bearer(admin.token))
      ).body.data.map((s: { full_name: string }) => s.full_name);
    expect(await search('nguyen minh')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('MINH nguyễn')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('toan 9a')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('hv-0001')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('0912000002')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('tran thi hoa')).toEqual(['Nguyễn Minh Anh']);
    expect(await search('100%')).toEqual([]);
  });

  it('filters by class, branch and status; lists live classes', async () => {
    const { q3, q7, admin } = await setup();
    const klass = await createClass(q7.id, 'Toán 9B');
    const enrolled = await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({ class_id: klass.id, student: { full_name: 'Phạm Bảo' } });
    await api()
      .post('/api/v1/students')
      .set(bearer(admin.token))
      .send(newStudent(q3.id, { guardians: [] }));

    const byClass = await api()
      .get(`/api/v1/students?class_id=${klass.id}`)
      .set(bearer(admin.token));
    expect(byClass.body.data).toMatchObject([
      { id: enrolled.body.data.student.id, classes: [{ id: klass.id, name: 'Toán 9B' }] },
    ]);
    const byBranch = await api()
      .get(`/api/v1/students?branch_id=${q3.id}`)
      .set(bearer(admin.token));
    expect(byBranch.body.meta.total).toBe(1);
    const left = await api().get('/api/v1/students?status=left').set(bearer(admin.token));
    expect(left.body.meta.total).toBe(0);
  });
});

describe('PATCH /students/:id', () => {
  it('marking a student as left ends their live enrollments today', async () => {
    const { q3, admin } = await setup();
    const klass = await createClass(q3.id, 'Toán 9A');
    const e = await api()
      .post('/api/v1/enrollments')
      .set(bearer(admin.token))
      .send({ class_id: klass.id, student: { full_name: 'Phạm Bảo' }, start_date: '2026-01-05' });

    const res = await api()
      .patch(`/api/v1/students/${e.body.data.student.id}`)
      .set(bearer(admin.token))
      .send({ status: 'left' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('left');
    expect(res.body.data.enrollments[0]).toMatchObject({ status: 'ended' });

    const [row] = await db.select().from(enrollments).where(eq(enrollments.id, e.body.data.id));
    expect(row!.endDate).not.toBeNull();
  });

  it('staff cannot move a student to an unassigned branch', async () => {
    const { q3, q7, staffQ3 } = await setup();
    const s = await api()
      .post('/api/v1/students')
      .set(bearer(staffQ3.token))
      .send(newStudent(q3.id));
    const res = await api()
      .patch(`/api/v1/students/${s.body.data.id}`)
      .set(bearer(staffQ3.token))
      .send({ branch_id: q7.id });
    expect(res.status).toBe(403);
  });
});

describe('guardians', () => {
  it('check-phone warns about an existing student or guardian phone', async () => {
    const { q3, admin } = await setup();
    await api().post('/api/v1/students').set(bearer(admin.token)).send(newStudent(q3.id));

    const res = await api()
      .get('/api/v1/students/check-phone?phone=0912000002')
      .set(bearer(admin.token));
    expect(res.body.data).toMatchObject({
      exists: true,
      students: [],
      guardians: [
        {
          full_name: 'Trần Thị Hoa',
          students: [{ code: 'HV-0001', full_name: 'Nguyễn Minh Anh' }],
        },
      ],
    });
    const none = await api()
      .get('/api/v1/students/check-phone?phone=0999999999')
      .set(bearer(admin.token));
    expect(none.body.data.exists).toBe(false);
  });

  it('GET /guardians searches by phone prefix', async () => {
    const { q3, admin } = await setup();
    await api().post('/api/v1/students').set(bearer(admin.token)).send(newStudent(q3.id));
    const res = await api().get('/api/v1/guardians?phone=0912').set(bearer(admin.token));
    expect(res.body.meta.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({ full_name: 'Trần Thị Hoa', phone: '0912000002' });
  });

  it('links an existing guardian, switches the primary, edits and removes the link', async () => {
    const { q3, admin } = await setup();
    const a = await api().post('/api/v1/students').set(bearer(admin.token)).send(newStudent(q3.id));
    const b = await api()
      .post('/api/v1/students')
      .set(bearer(admin.token))
      .send(newStudent(q3.id, { full_name: 'Nguyễn Minh Khoa', guardians: [] }));
    const mom = a.body.data.guardians[0].id;
    const sid = b.body.data.id;

    // sibling: reuse the same guardian; first guardian of the student becomes primary
    const linked = await api()
      .post(`/api/v1/students/${sid}/guardians`)
      .set(bearer(admin.token))
      .send({ guardian_id: mom, relation: 'Mẹ' });
    expect(linked.status).toBe(201);
    expect(linked.body.data).toMatchObject([{ id: mom, is_primary: true }]);

    const dup = await api()
      .post(`/api/v1/students/${sid}/guardians`)
      .set(bearer(admin.token))
      .send({ guardian_id: mom });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('GUARDIAN_ALREADY_LINKED');

    const dad = await api()
      .post(`/api/v1/students/${sid}/guardians`)
      .set(bearer(admin.token))
      .send({ full_name: 'Nguyễn Văn Tâm', phone: '0912000003', relation: 'Bố', is_primary: true });
    const primary = dad.body.data.filter((g: { is_primary: boolean }) => g.is_primary);
    expect(primary).toMatchObject([{ full_name: 'Nguyễn Văn Tâm' }]);

    const edited = await api()
      .patch(`/api/v1/students/${sid}/guardians/${mom}`)
      .set(bearer(admin.token))
      .send({ relation: 'Mẹ ruột', is_primary: true });
    expect(edited.body.data[0]).toMatchObject({ id: mom, relation: 'Mẹ ruột', is_primary: true });

    expect(
      (await api().delete(`/api/v1/students/${sid}/guardians/${mom}`).set(bearer(admin.token)))
        .status,
    ).toBe(204);
    const gone = await api()
      .delete(`/api/v1/students/${sid}/guardians/${mom}`)
      .set(bearer(admin.token));
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe('GUARDIAN_NOT_LINKED');
  });

  it('unknown guardian_id -> 422 GUARDIAN_NOT_FOUND', async () => {
    const { q3, admin } = await setup();
    const s = await api()
      .post('/api/v1/students')
      .set(bearer(admin.token))
      .send(newStudent(q3.id, { guardians: [] }));
    const res = await api()
      .post(`/api/v1/students/${s.body.data.id}/guardians`)
      .set(bearer(admin.token))
      .send({ guardian_id: crypto.randomUUID() });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('GUARDIAN_NOT_FOUND');
  });
});
