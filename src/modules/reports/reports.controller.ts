import type { RequestHandler } from 'express';

import { parse } from '../../lib/validation';
import { reportQuery } from './reports.schemas';
import * as reportsService from './reports.service';

export const monthly: RequestHandler = async (req, res) => {
  const q = parse(reportQuery, req.query);
  res.json({ data: await reportsService.monthlyReport(q.month, q.branch_id) });
};

export const monthlyClasses: RequestHandler = async (req, res) => {
  const q = parse(reportQuery, req.query);
  res.json({ data: await reportsService.monthlyClassReport(q.month, q.branch_id) });
};
