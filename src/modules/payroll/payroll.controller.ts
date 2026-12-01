import type { RequestHandler } from 'express';

import { paginationQuery } from '../../lib/pagination';
import { parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { monthParams, reopenBody, teacherPayrollParams } from './payroll.schemas';
import * as payrollService from './payroll.service';

export const list: RequestHandler = async (req, res) => {
  res.json(await payrollService.listPeriods(parse(paginationQuery, req.query)));
};

export const get: RequestHandler = async (req, res) => {
  const { month } = parse(monthParams, req.params);
  res.json({ data: await payrollService.getPeriod(month) });
};

export const teacher: RequestHandler = async (req, res) => {
  const { month, id } = parse(teacherPayrollParams, req.params);
  res.json({ data: await payrollService.getTeacherPayroll(month, id) });
};

export const approve: RequestHandler = async (req, res) => {
  const { month } = parse(monthParams, req.params);
  res.json({ data: await payrollService.approvePeriod(currentUser(req).id, month) });
};

export const reopen: RequestHandler = async (req, res) => {
  const { month } = parse(monthParams, req.params);
  const { reason } = parse(reopenBody, req.body ?? {});
  res.json({ data: await payrollService.reopenPeriod(currentUser(req).id, month, reason) });
};
