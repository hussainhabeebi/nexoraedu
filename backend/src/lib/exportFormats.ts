/**
 * Report exports in the common standard of the client document: Excel and PDF carrying the Nexora logo, dates as
 * DD-MM-YYYY. `sendTable` turns any list of rows into an .xlsx or a landscape PDF table.
 */
import type { Response } from 'express';
import PDFDocument from './pdf';
import { toXlsx, XLSX_TYPE, type Cell } from './xlsx';

/** "2026-12-17" or an ISO timestamp → "17-12-2026" (other values unchanged). */
export function ddmmyyyy(v: unknown): unknown {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : ddmmyyyy(v.toISOString());
  if (typeof v !== 'string') return v;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+Z?)?$/.exec(v);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : v;
}

const cell = (v: unknown): Cell => {
  const d = ddmmyyyy(v);
  if (d == null) return '';
  if (typeof d === 'bigint') return Number(d);
  if (typeof d === 'number' || typeof d === 'string') return d;
  if (typeof d === 'boolean') return d ? 'Yes' : 'No';
  return String(d);
};

/** The Nexora mark (navy circle, orange N) and wordmark at the top of a PDF page. */
export function pdfHeader(doc: InstanceType<typeof PDFDocument>, title: string, subtitle: string) {
  doc.save().translate(40, 30).scale(0.5);
  doc.circle(32, 32, 32).fill('#1e3a8a');
  doc.path('M20 46V18h6l12 16V18h6v28h-6L26 30v16z').fill('#f97316');
  doc.restore();
  doc.fillColor('#1e3a8a').font('Helvetica-Bold').fontSize(16).text('NEXORA', 80, 34, { continued: true }).fillColor('#f97316').text(' ACADEMY');
  doc.fillColor('#111').fontSize(12).text(title, 40, 75);
  doc.fillColor('#64748b').font('Helvetica').fontSize(8).text(subtitle, 40, 92);
}

/** Writes a table (first column wider) as a landscape A4 PDF to the response. */
export function pdfTable(res: Response, title: string, subtitle: string, header: string[], rows: Cell[][]) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40 });
  doc.pipe(res);
  pdfHeader(doc, title, subtitle);
  const usable = doc.page.width - 80;
  const first = header.length > 1 ? Math.min(160, usable / header.length * 1.6) : usable;
  const widths = [first, ...header.slice(1).map(() => (usable - first) / Math.max(1, header.length - 1))];
  const size = header.length > 12 ? 6.5 : header.length > 8 ? 7 : 8;
  let y = 115;
  const line = (cells: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor('#111');
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: widths[i] - 4 })));
    if (y + h > doc.page.height - 40) { doc.addPage(); y = 40; }
    let x = 40;
    cells.forEach((c, i) => { doc.text(c, x + 2, y, { width: widths[i] - 4 }); x += widths[i]; });
    y += h + 5;
    doc.moveTo(40, y - 2).lineTo(doc.page.width - 40, y - 2).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
  };
  line(header, true);
  for (const r of rows) line(r.map((c) => (c == null ? '' : String(c))), false);
  if (!rows.length) doc.font('Helvetica').fontSize(9).text('No rows.', 40, y);
  doc.end();
}

/** Sends rows (objects keyed by column name) as .xlsx or .pdf. */
export function sendTable(res: Response, format: 'xlsx' | 'pdf', o: { filename: string; title: string; subtitle: string; rows: Record<string, unknown>[]; columns?: string[] }) {
  const header = o.columns ?? (o.rows[0] ? Object.keys(o.rows[0]) : ['No rows']);
  const data = o.rows.map((r) => header.map((h) => cell(r[h])));
  if (format === 'xlsx') {
    res.setHeader('Content-Type', XLSX_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${o.filename}.xlsx"`);
    return res.send(toXlsx([{ name: o.title.slice(0, 31), title: o.title, subtitle: o.subtitle, header, rows: data }]));
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${o.filename}.pdf"`);
  pdfTable(res, o.title, o.subtitle, header, data);
}
