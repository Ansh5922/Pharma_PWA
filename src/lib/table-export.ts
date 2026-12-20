/**
 * CSV and PDF export of on-screen tables (timelines, recall lists, audit log).
 * CSV: RFC 4180 quoting, UTF-8 BOM (Excel opens ₹ and Hindi correctly), and cells that a
 * spreadsheet would run as a formula (= + - @ tab CR) are prefixed with ' (CSV injection guard).
 */
export interface Column<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
  /** Relative width in the PDF (default 1). */
  width?: number;
  align?: 'left' | 'right';
}

export function csvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(columns: Column<T>[], rows: T[]): string {
  const lines = [columns.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(','))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function csvBlob<T>(columns: Column<T>[], rows: T[]): Blob {
  return new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' });
}

/** jsPDF fonts have no ₹ glyph; print "Rs." in PDFs. Other non-Latin-1 text is replaced with "?". */
const pdfText = (v: string | number | null | undefined) =>
  String(v ?? '')
    .replace(/₹/g, 'Rs. ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

export async function tablePdf<T>(title: string, subtitle: string, columns: Column<T>[], rows: T[]): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  const W = 297;
  const M = 10;
  const total = columns.reduce((s, c) => s + (c.width ?? 1), 0);
  const widths = columns.map((c) => ((W - 2 * M) * (c.width ?? 1)) / total);
  let y = 14;
  let page = 1;
  const header = () => {
    doc.setFont('helvetica', 'bold').setFontSize(13).text(pdfText(title), M, y);
    doc.setFont('helvetica', 'normal').setFontSize(8).text(pdfText(subtitle), M, (y += 5));
    doc.text(`Page ${page}`, W - M, 14, { align: 'right' });
    y += 6;
    doc.setFont('helvetica', 'bold').setFontSize(8);
    let x = M;
    columns.forEach((c, i) => {
      doc.text(pdfText(c.header), c.align === 'right' ? x + widths[i]! - 1 : x + 1, y, c.align === 'right' ? { align: 'right' } : {});
      x += widths[i]!;
    });
    doc.line(M, (y += 1.5), W - M, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
  };
  header();
  for (const r of rows) {
    const cells = columns.map((c, i) => doc.splitTextToSize(pdfText(c.value(r)), widths[i]! - 2) as string[]);
    const h = Math.max(...cells.map((l) => l.length)) * 3.4;
    if (y + h > 200) {
      doc.addPage();
      page++;
      y = 14;
      header();
    }
    let x = M;
    cells.forEach((lines, i) => {
      const c = columns[i]!;
      doc.text(lines, c.align === 'right' ? x + widths[i]! - 1 : x + 1, y, c.align === 'right' ? { align: 'right' } : {});
      x += widths[i]!;
    });
    y += h + 1;
  }
  if (!rows.length) doc.text('No rows.', M, y);
  return doc.output('blob');
}
