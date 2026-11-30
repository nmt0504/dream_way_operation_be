import path from 'node:path';

import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { and, eq, lt, sql } from 'drizzle-orm';
import PDFDocument from 'pdfkit';

import { db } from '../../db';
import { branches, classes, invoices, payments, settings, students, users } from '../../db/schema';
import { formatVND } from '../../lib/money';
import type { AuthUser } from '../../middlewares/authenticate';
import { getVisiblePayment } from './payments.service';

// A5 portrait in PDF points; the PNG is rendered at 2x for printing / sending over chat apps
const WIDTH = 419.53;
const HEIGHT = 595.28;
const MARGIN = 32;
const PNG_SCALE = 2;

// Built-in PDF fonts have no Vietnamese glyphs; src|dist/modules/payments -> <root>/assets/fonts
const FONT_DIR = path.resolve(__dirname, '../../../assets/fonts');
const FONT_REGULAR = path.join(FONT_DIR, 'BeVietnamPro-Regular.ttf');
const FONT_BOLD = path.join(FONT_DIR, 'BeVietnamPro-Bold.ttf');
let canvasFontsReady = false;

type TextOpts = {
  size: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  // box width for alignment; defaults to the content width
  width?: number;
  color?: string;
};

// Minimal drawing surface so one layout renders to both PDF and PNG
interface Painter {
  text(s: string, x: number, y: number, o: TextOpts): void;
  line(x1: number, y1: number, x2: number, y2: number): void;
}

export type ReceiptData = Awaited<ReturnType<typeof loadReceipt>>;

const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

async function loadReceipt(paymentId: string) {
  const [row] = await db
    .select({
      payment: payments,
      invoice: {
        code: invoices.code,
        periodStart: invoices.periodStart,
        periodEnd: invoices.periodEnd,
        totalAmount: invoices.totalAmount,
      },
      student: { code: students.code, fullName: students.fullName },
      className: classes.name,
      branch: { name: branches.name, address: branches.address },
      collector: users.fullName,
    })
    .from(payments)
    .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
    .innerJoin(students, eq(students.id, invoices.studentId))
    .innerJoin(classes, eq(classes.id, invoices.classId))
    .innerJoin(branches, eq(branches.id, classes.branchId))
    .leftJoin(users, eq(users.id, payments.collectedBy))
    .where(eq(payments.id, paymentId));
  if (!row) throw new Error('payment vanished');

  // Amounts as of this payment: earlier payments that are still valid
  const [before] = await db
    .select({ value: sql<string>`coalesce(sum(${payments.amount}), 0)` })
    .from(payments)
    .where(
      and(
        eq(payments.invoiceId, row.payment.invoiceId),
        sql`${payments.voidedAt} is null`,
        lt(payments.createdAt, row.payment.createdAt),
      ),
    );
  const [center] = await db.select().from(settings);
  const paidBefore = Number(before?.value ?? 0);

  return {
    ...row,
    centerName: center?.centerName ?? 'DreamWay',
    centerAddress: center?.settings.address ?? null,
    paidBefore,
    balanceAfter: row.invoice.totalAmount - paidBefore - row.payment.amount,
  };
}

function drawReceipt(p: Painter, r: ReceiptData) {
  const w = WIDTH - 2 * MARGIN;
  const x = MARGIN;
  let y = MARGIN;

  p.text(r.centerName.toUpperCase(), x, y, { size: 13, bold: true });
  y += 18;
  const address = [r.branch.name, r.branch.address ?? r.centerAddress].filter(Boolean).join(' – ');
  p.text(address, x, y, { size: 9, color: '#555555' });
  y += 34;

  p.text('BIÊN NHẬN THU HỌC PHÍ', x, y, { size: 16, bold: true, align: 'center', width: w });
  y += 24;
  p.text(`Số: ${r.payment.receiptNo}   ·   Ngày: ${fmtDate(r.payment.paidOn)}`, x, y, {
    size: 10,
    align: 'center',
    width: w,
  });
  y += 18;
  if (r.payment.voidedAt) {
    p.text(`ĐÃ HỦY – ${r.payment.voidReason ?? ''}`, x, y, {
      size: 11,
      bold: true,
      align: 'center',
      width: w,
      color: '#C62828',
    });
    y += 18;
  }
  y += 12;

  const rows: [string, string][] = [
    ['Học viên', `${r.student.fullName} (${r.student.code})`],
    ['Lớp', r.className],
    ['Hóa đơn', r.invoice.code],
    ['Kỳ học phí', `${fmtDate(r.invoice.periodStart)} – ${fmtDate(r.invoice.periodEnd)}`],
    ['Hình thức', r.payment.method === 'cash' ? 'Tiền mặt' : 'Chuyển khoản'],
  ];
  if (r.payment.payerName) rows.splice(4, 0, ['Người nộp', r.payment.payerName]);
  if (r.payment.note) rows.push(['Ghi chú', r.payment.note]);
  for (const [label, value] of rows) {
    p.text(`${label}:`, x, y, { size: 11, color: '#555555' });
    p.text(value, x + 90, y, { size: 11, width: w - 90 });
    y += 20;
  }

  y += 6;
  p.line(x, y, x + w, y);
  y += 14;
  const amounts: [string, number, boolean][] = [
    ['Tổng hóa đơn', r.invoice.totalAmount, false],
    ['Đã thu trước đó', r.paidBefore, false],
    ['Số tiền thu lần này', r.payment.amount, true],
    ['Còn lại', r.balanceAfter, false],
  ];
  for (const [label, amount, strong] of amounts) {
    const size = strong ? 13 : 11;
    p.text(label, x, y, { size, bold: strong });
    p.text(formatVND(amount), x, y, { size, bold: strong, align: 'right', width: w });
    y += strong ? 24 : 20;
  }
  y += 4;
  p.line(x, y, x + w, y);

  y += 36;
  const half = w / 2;
  p.text('Người nộp tiền', x, y, { size: 11, bold: true, align: 'center', width: half });
  p.text('Người thu tiền', x + half, y, { size: 11, bold: true, align: 'center', width: half });
  y += 16;
  p.text('(Ký, ghi rõ họ tên)', x, y, { size: 9, color: '#555555', align: 'center', width: half });
  p.text('(Ký, ghi rõ họ tên)', x + half, y, {
    size: 9,
    color: '#555555',
    align: 'center',
    width: half,
  });
  y += 70;
  if (r.payment.payerName) {
    p.text(r.payment.payerName, x, y, { size: 11, align: 'center', width: half });
  }
  if (r.collector) {
    p.text(r.collector, x + half, y, { size: 11, align: 'center', width: half });
  }
}

function renderPdf(r: ReceiptData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 0, info: { Title: r.payment.receiptNo } });
  doc.registerFont('regular', FONT_REGULAR);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  drawReceipt(
    {
      text: (s, x, y, o) => {
        doc
          .font(o.bold ? 'bold' : 'regular')
          .fontSize(o.size)
          .fillColor(o.color ?? '#111111')
          .text(s, x, y, {
            width: o.width ?? WIDTH - MARGIN - x,
            align: o.align ?? 'left',
            lineBreak: false,
          });
      },
      line: (x1, y1, x2, y2) => {
        doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(0.5).strokeColor('#999999').stroke();
      },
    },
    r,
  );
  doc.end();
  return done;
}

function renderPng(r: ReceiptData): Buffer {
  if (!canvasFontsReady) {
    GlobalFonts.registerFromPath(FONT_REGULAR, 'ReceiptRegular');
    GlobalFonts.registerFromPath(FONT_BOLD, 'ReceiptBold');
    canvasFontsReady = true;
  }
  const canvas = createCanvas(Math.round(WIDTH * PNG_SCALE), Math.round(HEIGHT * PNG_SCALE));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(PNG_SCALE, PNG_SCALE);
  ctx.textBaseline = 'top';

  drawReceipt(
    {
      text: (s, x, y, o) => {
        const width = o.width ?? WIDTH - MARGIN - x;
        const align = o.align ?? 'left';
        ctx.font = `${o.size}px ${o.bold ? 'ReceiptBold' : 'ReceiptRegular'}`;
        ctx.fillStyle = o.color ?? '#111111';
        ctx.textAlign = align;
        const ax = align === 'center' ? x + width / 2 : align === 'right' ? x + width : x;
        ctx.fillText(s, ax, y, width);
      },
      line: (x1, y1, x2, y2) => {
        ctx.strokeStyle = '#999999';
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      },
    },
    r,
  );
  return canvas.toBuffer('image/png');
}

export async function renderReceipt(user: AuthUser, paymentId: string, format: 'pdf' | 'png') {
  await getVisiblePayment(user, paymentId);
  const data = await loadReceipt(paymentId);
  return {
    filename: `${data.payment.receiptNo}.${format}`,
    contentType: format === 'pdf' ? 'application/pdf' : 'image/png',
    body: format === 'pdf' ? await renderPdf(data) : renderPng(data),
  };
}
