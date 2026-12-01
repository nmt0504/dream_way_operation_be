import type { RequestHandler } from 'express';

import { parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { dashboardQuery } from './dashboard.schemas';
import * as dashboardService from './dashboard.service';

export const overview: RequestHandler = async (req, res) => {
  const { branch_id } = parse(dashboardQuery, req.query);
  res.json({ data: await dashboardService.overview(currentUser(req), branch_id) });
};

export const todo: RequestHandler = async (req, res) => {
  const { branch_id } = parse(dashboardQuery, req.query);
  const items = await dashboardService.todo(currentUser(req), branch_id);
  // total = number of open items (the badge on "Cần xử lý hôm nay"), not the sum of counts
  res.json({ data: { total: items.length, items } });
};
