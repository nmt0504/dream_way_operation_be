import type { RequestHandler } from 'express';

import { parse } from '../../lib/validation';
import { searchGuardiansQuery } from './guardians.schemas';
import * as guardiansService from './guardians.service';

export const search: RequestHandler = async (req, res) => {
  const { phone, ...p } = parse(searchGuardiansQuery, req.query);
  res.json(await guardiansService.searchGuardians(phone, p));
};
