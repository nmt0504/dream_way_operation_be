import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as teachersController from './teachers.controller';

export const teachersRouter = Router();

teachersRouter.use(authenticate());

teachersRouter.get('/', authorize('teachers.read'), teachersController.list);
teachersRouter.post('/', authorize('teachers.manage'), idempotency, teachersController.create);
teachersRouter.get('/:id', authorize('teachers.read'), teachersController.get);
teachersRouter.patch('/:id', authorize('teachers.manage'), teachersController.update);
teachersRouter.get('/:id/rates', authorize('teacher_rates.manage'), teachersController.listRates);
teachersRouter.post(
  '/:id/rates',
  authorize('teacher_rates.manage'),
  idempotency,
  teachersController.createRate,
);
