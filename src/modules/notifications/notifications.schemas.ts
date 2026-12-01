import { z } from 'zod';

import { paginationQuery } from '../../lib/pagination';

export const listNotificationsQuery = paginationQuery.extend({
  unread: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
