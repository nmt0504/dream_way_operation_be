import { z } from 'zod';

import { monthSchema } from '../../lib/dates';

// branch_id omitted = whole center
export const reportQuery = z.object({ month: monthSchema, branch_id: z.uuid().optional() });
