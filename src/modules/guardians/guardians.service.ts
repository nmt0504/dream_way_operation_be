import { asc, count, like } from 'drizzle-orm';

import { db } from '../../db';
import { guardians } from '../../db/schema';
import { type Pagination, offsetOf, paged } from '../../lib/pagination';
import { withChildren } from '../students/students.service';

// Guardians are shared across branches (siblings may study at different branches)
export async function searchGuardians(phonePrefix: string, p: Pagination) {
  const where = like(guardians.phone, `${phonePrefix}%`);
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(guardians)
      .where(where)
      .orderBy(asc(guardians.phone), asc(guardians.fullName))
      .limit(p.page_size)
      .offset(offsetOf(p)),
    db.select({ value: count() }).from(guardians).where(where),
  ]);
  return paged(await withChildren(rows), total?.value ?? 0, p);
}
