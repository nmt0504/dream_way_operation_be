import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as schedulesController from './schedules.controller';

export const schedulesRouter = Router();

schedulesRouter.use(authenticate(), authorize('classes.manage'));

schedulesRouter.patch('/:id', schedulesController.update);
schedulesRouter.delete('/:id', schedulesController.end);
