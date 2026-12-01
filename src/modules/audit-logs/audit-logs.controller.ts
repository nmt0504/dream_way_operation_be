import type { RequestHandler } from 'express';

import { parse } from '../../lib/validation';
import { listAuditLogsQuery } from './audit-logs.schemas';
import * as auditLogsService from './audit-logs.service';

export const list: RequestHandler = async (req, res) => {
  res.json(await auditLogsService.listAuditLogs(parse(listAuditLogsQuery, req.query)));
};
