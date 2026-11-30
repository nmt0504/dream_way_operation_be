import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import * as paymentsController from './payments.controller';

export const paymentsRouter = Router();

paymentsRouter.use(authenticate());

paymentsRouter.post('/:id/void', authorize('invoices.admin'), paymentsController.voidPayment);
paymentsRouter.get('/:id/receipt', authorize('invoices.read'), paymentsController.receipt);
