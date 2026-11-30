import { Router } from 'express';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as invoicesController from './invoices.controller';

export const invoicesRouter = Router();

invoicesRouter.use(authenticate());

const read = authorize('invoices.read');
const manage = authorize('invoices.manage');
const admin = authorize('invoices.admin');

// static paths before /:id
invoicesRouter.get('/', read, invoicesController.list);
invoicesRouter.get('/summary', read, invoicesController.summary);
invoicesRouter.post('/generate', admin, invoicesController.generate);
invoicesRouter.post('/', manage, idempotency, invoicesController.create);
invoicesRouter.get('/:id', read, invoicesController.get);
invoicesRouter.patch('/:id', manage, invoicesController.update);
invoicesRouter.post('/:id/cancel', admin, invoicesController.cancel);
invoicesRouter.post('/:id/payments', manage, idempotency, invoicesController.recordPayment);
