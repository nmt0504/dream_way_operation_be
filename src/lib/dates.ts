import { z } from 'zod';

// All business dates are in Vietnam time
export const todayVN = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

export const dateSchema = z.iso.date();
