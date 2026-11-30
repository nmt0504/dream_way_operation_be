import { Router } from 'express';
import multer from 'multer';

import { authenticate } from '../../middlewares/authenticate';
import { authorize } from '../../middlewares/authorize';
import { idempotency } from '../../middlewares/idempotency';
import * as attendanceController from '../attendance/attendance.controller';
import * as invoicesController from '../invoices/invoices.controller';
import * as studentsController from './students.controller';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export const studentsRouter = Router();

studentsRouter.use(authenticate());

const read = authorize('students.read');
const manage = authorize('students.manage');

studentsRouter.get('/', read, studentsController.list);
// static paths before /:id
studentsRouter.get('/check-phone', manage, studentsController.checkPhone);
studentsRouter.post('/import', manage, upload.single('file'), studentsController.importFile);
studentsRouter.post('/', manage, idempotency, studentsController.create);
studentsRouter.get('/:id', read, studentsController.get);
studentsRouter.patch('/:id', manage, studentsController.update);
studentsRouter.get('/:id/attendance', read, attendanceController.forStudent);
studentsRouter.get('/:id/invoices', authorize('invoices.read'), invoicesController.forStudent);
studentsRouter.post('/:id/guardians', manage, studentsController.addGuardian);
studentsRouter.patch('/:id/guardians/:gid', manage, studentsController.updateGuardian);
studentsRouter.delete('/:id/guardians/:gid', manage, studentsController.removeGuardian);
