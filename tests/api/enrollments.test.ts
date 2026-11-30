import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { db, pool } from '../../src/db';
import { guardians, students } from '../../src/db/schema';
import { todayVN } from '../../src/lib/dates';
import { api, bearer, createBranch, createClass, createUser, resetDb } from '../helpers/api';

beforeEach(resetDb);
afterAll(() => pool.end());

async function setup() {
  const q3 = await createBranch('Cơ sở Q.3');
  const staff = await createUser({ role: 'staff', branchIds: [q3.id] });
  const klass = await createClass(q3.id, 'Toán 9A');
  return { q3, staff, klass };
}

const enroll = (token: string, body: object) =>
  api().post('/api/v1/enrollments').set(bearer(token)).send(body);

describe('POST /enrollments', () => {
  it('creates a new student + guardians and enrolls them in one call', async () => {
    const { q3, staff, klass } = await setup();
    const res = await enroll(staff.token, {
      class_id: klass.id,
      student: { full_name: 'Nguyễn Minh Anh', dob: '2012-05-04' },
      guardians: [
        { full_name: 'Trần Thị Hoa', phone: '0912000002', relation: 'Mẹ' },
        { full_name: 'Nguyễn Văn Tâm', phone: '0912000003', relation: 'Bố' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      class_id: klass.id,
      start_date: todayVN(),
      end_date: null,
      status: 'active',
      student: { code: 'HV-0001', full_name: 'Nguyễn Minh Anh' },
    });

    const profile = await api()
      .get(`/api/v1/students/${res.body.data.student.id}`)
      .set(bearer(staff.token));
    expect(profile.body.data.branch.id).toBe(q3.id);
    expect(profile.body.data.guardians).toHaveLength(2);
    expect(profile.body.data.enrollments).toMatchObject([
      { class: { id: klass.id }, status: 'active' },
    ]);
  });

  describe('rollback', () => {
    afterEach(async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS test_fail_enrollment ON core.enrollments`);
      await db.execute(sql`DROP FUNCTION IF EXISTS core.test_fail_enrollment()`);
    });

    it('a failure at the enrollment step leaves no student, guardian or used HV code', async () => {
      const { staff, klass } = await setup();
      await db.execute(sql`CREATE FUNCTION core.test_fail_enrollment() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'boom'; END $$`);
      await db.execute(sql`CREATE TRIGGER test_fail_enrollment BEFORE INSERT ON core.enrollments
        FOR EACH ROW EXECUTE FUNCTION core.test_fail_enrollment()`);

      const res = await enroll(staff.token, {
        class_id: klass.id,
        student: { full_name: 'Nguyễn Minh Anh' },
        guardians: [{ full_name: 'Trần Thị Hoa', phone: '0912000002' }],
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await db.select().from(students)).toHaveLength(0);
      expect(await db.select().from(guardians)).toHaveLength(0);

      await db.execute(sql`DROP TRIGGER test_fail_enrollment ON core.enrollments`);
      const next = await enroll(staff.token, {
        class_id: klass.id,
        student: { full_name: 'Lê Văn Bình' },
      });
      expect(next.body.data.student.code).toBe('HV-0001');
    });
  });

  it('one live enrollment per student and class (409 ENROLLMENT_EXISTS)', async () => {
    const { staff, klass } = await setup();
    const first = await enroll(staff.token, {
      class_id: klass.id,
      student: { full_name: 'Phạm Bảo' },
    });
    const again = await enroll(staff.token, {
      class_id: klass.id,
      student_id: first.body.data.student.id,
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ENROLLMENT_EXISTS');

    // after ending the first enrollment the student can be enrolled again
    await api()
      .patch(`/api/v1/enrollments/${first.body.data.id}`)
      .set(bearer(staff.token))
      .send({ status: 'ended' });
    const back = await enroll(staff.token, {
      class_id: klass.id,
      student_id: first.body.data.student.id,
    });
    expect(back.status).toBe(201);
  });

  it('closed class -> 409 CLASS_CLOSED', async () => {
    const { q3, staff } = await setup();
    const closed = await createClass(q3.id, 'Lý 8');
    await api()
      .patch(`/api/v1/classes/${closed.id}`)
      .set(bearer(staff.token))
      .send({ status: 'closed' });
    const res = await enroll(staff.token, { class_id: closed.id, student: { full_name: 'X' } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CLASS_CLOSED', field: 'class_id' });
  });

  it('student who left -> 409 STUDENT_LEFT', async () => {
    const { q3, staff, klass } = await setup();
    const other = await createClass(q3.id, 'Lý 8');
    const e = await enroll(staff.token, { class_id: klass.id, student: { full_name: 'Phạm Bảo' } });
    await api()
      .patch(`/api/v1/students/${e.body.data.student.id}`)
      .set(bearer(staff.token))
      .send({ status: 'left' });
    const res = await enroll(staff.token, {
      class_id: other.id,
      student_id: e.body.data.student.id,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STUDENT_LEFT');
  });

  it('needs exactly one of student_id / student', async () => {
    const { staff, klass } = await setup();
    const res = await enroll(staff.token, { class_id: klass.id });
    expect(res.status).toBe(400);
    expect(res.body.error.field).toBe('student_id');
  });

  it('class of another branch is not found for staff', async () => {
    const { staff } = await setup();
    const q7 = await createBranch('Cơ sở Q.7');
    const other = await createClass(q7.id, 'Toán 9B');
    const res = await enroll(staff.token, { class_id: other.id, student: { full_name: 'X' } });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('CLASS_NOT_FOUND');
  });
});

describe('PATCH /enrollments/:id', () => {
  it('pauses, resumes and ends; an ended enrollment is final (409 ENROLLMENT_ENDED)', async () => {
    const { staff, klass } = await setup();
    const e = await enroll(staff.token, {
      class_id: klass.id,
      student: { full_name: 'Phạm Bảo' },
      start_date: '2026-01-05',
    });
    const patch = (body: object) =>
      api().patch(`/api/v1/enrollments/${e.body.data.id}`).set(bearer(staff.token)).send(body);

    expect((await patch({ status: 'paused' })).body.data.status).toBe('paused');
    expect((await patch({ status: 'active' })).body.data.status).toBe('active');
    const ended = await patch({ status: 'ended', end_date: '2026-03-31' });
    expect(ended.body.data).toMatchObject({ status: 'ended', end_date: '2026-03-31' });

    const again = await patch({ status: 'active' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ENROLLMENT_ENDED');
  });

  it('GET /classes/:id/enrollments filters by status', async () => {
    const { staff, klass } = await setup();
    const a = await enroll(staff.token, { class_id: klass.id, student: { full_name: 'An' } });
    await enroll(staff.token, { class_id: klass.id, student: { full_name: 'Bình' } });
    await api()
      .patch(`/api/v1/enrollments/${a.body.data.id}`)
      .set(bearer(staff.token))
      .send({ status: 'paused' });

    const all = await api().get(`/api/v1/classes/${klass.id}/enrollments`).set(bearer(staff.token));
    expect(all.body.meta.total).toBe(2);
    const paused = await api()
      .get(`/api/v1/classes/${klass.id}/enrollments?status=paused`)
      .set(bearer(staff.token));
    expect(paused.body.data).toMatchObject([{ status: 'paused', student: { full_name: 'An' } }]);
  });

  it('unknown enrollment -> 404 ENROLLMENT_NOT_FOUND', async () => {
    const { staff } = await setup();
    const res = await api()
      .patch(`/api/v1/enrollments/${crypto.randomUUID()}`)
      .set(bearer(staff.token))
      .send({ status: 'paused' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ENROLLMENT_NOT_FOUND');
  });
});
