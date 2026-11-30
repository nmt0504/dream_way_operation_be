import { z } from 'zod';

// All business dates are in Vietnam time
export const todayVN = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

export const dateSchema = z.iso.date();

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
