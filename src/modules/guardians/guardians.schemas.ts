import { z } from 'zod';

import { paginationQuery } from '../../lib/pagination';

export const searchGuardiansQuery = paginationQuery.extend({
  // prefix of the phone number, at least 3 digits
  phone: z.string().regex(/^[0-9]{3,10}$/, 'Nhập ít nhất 3 chữ số của số điện thoại'),
});
