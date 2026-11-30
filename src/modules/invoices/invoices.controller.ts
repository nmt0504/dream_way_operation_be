import type { RequestHandler } from 'express';

import { idParams, parse } from '../../lib/validation';
import { currentUser } from '../../middlewares/authenticate';
import * as paymentsService from '../payments/payments.service';
import {
  createInvoiceBody,
  invoiceFiltersQuery,
  listInvoicesQuery,
  reasonBody,
  recordPaymentBody,
  updateInvoiceBody,
} from './invoices.schemas';
import * as invoicesService from './invoices.service';

export const list: RequestHandler = async (req, res) => {
  const { page, page_size, ...filters } = parse(listInvoicesQuery, req.query);
  res.json(await invoicesService.listInvoices(currentUser(req), filters, { page, page_size }));
};

export const summary: RequestHandler = async (req, res) => {
  const filters = parse(invoiceFiltersQuery, req.query);
  res.json({ data: await invoicesService.summarizeInvoices(currentUser(req), filters) });
};

export const create: RequestHandler = async (req, res) => {
  const body = parse(createInvoiceBody, req.body);
  res.status(201).json({ data: await invoicesService.createInvoice(currentUser(req), body) });
};

export const generate: RequestHandler = async (_req, res) => {
  res.json({ data: await invoicesService.runGeneration() });
};

export const get: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await invoicesService.getInvoice(currentUser(req), id) });
};

export const update: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateInvoiceBody, req.body);
  res.json({ data: await invoicesService.updateInvoice(currentUser(req), id, body) });
};

export const cancel: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const { reason } = parse(reasonBody, req.body);
  res.json({ data: await invoicesService.cancelInvoice(currentUser(req), id, reason) });
};

export const recordPayment: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(recordPaymentBody, req.body);
  res.status(201).json({ data: await paymentsService.recordPayment(currentUser(req), id, body) });
};

export const forStudent: RequestHandler = async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json(await invoicesService.listStudentInvoices(currentUser(req), id));
};
