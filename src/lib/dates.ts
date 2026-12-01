import { z } from 'zod';

// All business dates are in Vietnam time
export const todayVN = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

export const dateSchema = z.iso.date();

// Payroll period / report month
export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng phải theo dạng YYYY-MM');

// 'YYYY-MM' of an instant in Vietnam time
export const monthOfVN = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d).slice(0, 7);

// '2026-10' -> '10/2026' for user-facing messages
export const formatMonthVN = (month: string) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;

export const dateTimeSchema = z.iso.datetime({ offset: true });

const vnFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const vnTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

// "08:00–09:30 24/11" for user-facing messages
export function formatSlotVN(start: Date, durationMin: number) {
  const parts = vnFormat.formatToParts(start);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const end = new Date(start.getTime() + durationMin * 60_000);
  return `${vnTime.format(start)}–${vnTime.format(end)} ${get('day')}/${get('month')}`;
}

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
