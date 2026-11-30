import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as attendanceController from './attendance.controller';

export const attendanceRecordsRouter = Router();

attendanceRecordsRouter.patch(
  '/:id',
  authenticate(),
  authorize('attendance.take'),
  attendanceController.updateRecord,
);
