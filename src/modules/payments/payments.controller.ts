import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import { reasonBody, receiptQuery } from '../invoices/invoices.schemas';
import { renderReceipt } from './payments.receipt';
import * as paymentsService from './payments.service';

export const voidPayment: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const { reason } = parse(reasonBody, req.body);
  res.json({ data: await paymentsService.voidPayment(currentUser(req), id, reason) });
};

export const receipt: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const { format } = parse(receiptQuery, req.query);
  const file = await renderReceipt(currentUser(req), id, format);
  res
    .type(file.contentType)
    .setHeader('Content-Disposition', `inline; filename="${file.filename}"`)
    .send(file.body);
};
