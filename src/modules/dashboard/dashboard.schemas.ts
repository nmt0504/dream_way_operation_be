import { z } from 'zod';

// branch_id omitted = every branch the user is assigned to (admin: whole center)
export const dashboardQuery = z.object({ branch_id: z.uuid().optional() });
