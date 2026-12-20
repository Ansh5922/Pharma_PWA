import { cgstSgst } from '../domain/gst.ts';
import { formatINR } from '../domain/money.ts';
import { formatQty } from '../domain/qty.ts';
import { plural } from '../domain/units.ts';
import type { DbResult } from './db-client.ts';

export type BillData = NonNullable<DbResult<'bill'>>;
export interface Shop {
  name: string;
  address: string;
  gstin: string;
}

// jsPDF's built-in fonts have no ₹ glyph, so the PDF prints "Rs.".
const rs = (paise: number) => `Rs. ${formatINR(paise, { symbol: false })}`;
const exp = (e: string) => `${e.slice(5, 7)}/${e.slice(2, 4)}`;

/** A4 tax invoice / bill of supply as a PDF Blob. jsPDF is loaded only when a PDF is made. */
export async function invoicePdf(data: BillData, shop: Shop): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const { bill, items } = data;
  const gst = bill.gstMode === 'gst';
  const W = 210;
  const M = 12;
  let y = 16;

  doc.setFont('helvetica', 'bold').setFontSize(15).text(shop.name, M, y);
  doc.setFont('helvetica', 'normal').setFontSize(9);
  if (shop.address) doc.text(doc.splitTextToSize(shop.address, 120) as string[], M, (y += 5));
  if (shop.gstin) doc.text(`GSTIN: ${shop.gstin}`, M, (y += shop.address ? 9 : 5));
  doc.setFont('helvetica', 'bold').setFontSize(11).text(gst ? 'TAX INVOICE' : 'BILL OF SUPPLY', W - M, 16, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(9);
  doc.text(`Bill no: ${bill.billNo}`, W - M, 22, { align: 'right' });
  doc.text(`Date: ${new Date(bill.createdAt).toLocaleString('en-IN')}`, W - M, 27, { align: 'right' });
  doc.text(`Payment: ${bill.paymentMode === 'credit' ? 'Udhar (credit)' : bill.paymentMode.toUpperCase()}`, W - M, 32, { align: 'right' });
  y = Math.max(y, 32) + 6;
  const who = [bill.customerName && `Customer: ${bill.customerName}${bill.customerPhone ? ` (${bill.customerPhone})` : ''}`, bill.doctorName && `Doctor: ${bill.doctorName}`]
    .filter(Boolean)
    .join('    ');
  if (who) {
    doc.text(who, M, y);
    y += 6;
  }
  if (bill.cancelled) {
    doc.setTextColor(185, 28, 28).setFont('helvetica', 'bold').text('CANCELLED', W - M, y, { align: 'right' });
    doc.setTextColor(0).setFont('helvetica', 'normal');
    y += 6;
  }

  const cols = gst
    ? [
        { h: '#', x: M, w: 6 },
        { h: 'Item', x: M + 6, w: 56 },
        { h: 'HSN', x: M + 62, w: 14 },
        { h: 'Batch', x: M + 76, w: 22 },
        { h: 'Exp', x: M + 98, w: 11 },
        { h: 'Qty', x: M + 109, w: 22 },
        { h: 'MRP', x: M + 131, w: 18, r: true },
        { h: 'GST%', x: M + 149, w: 10, r: true },
        { h: 'Disc', x: M + 159, w: 13, r: true },
        { h: 'Amount', x: M + 172, w: 14, r: true },
      ]
    : [
        { h: '#', x: M, w: 6 },
        { h: 'Item', x: M + 6, w: 72 },
        { h: 'Batch', x: M + 78, w: 24 },
        { h: 'Exp', x: M + 102, w: 12 },
        { h: 'Qty', x: M + 114, w: 24 },
        { h: 'MRP', x: M + 138, w: 18, r: true },
        { h: 'Disc', x: M + 156, w: 14, r: true },
        { h: 'Amount', x: M + 170, w: 16, r: true },
      ];
  const header = () => {
    doc.setFont('helvetica', 'bold').setFontSize(8);
    doc.setDrawColor(150).line(M, y - 4, W - M, y - 4);
    for (const c of cols) doc.text(c.h, 'r' in c && c.r ? c.x + c.w : c.x, y, { align: 'r' in c && c.r ? 'right' : 'left' });
    doc.line(M, y + 2, W - M, y + 2);
    doc.setFont('helvetica', 'normal');
    y += 7;
  };
  header();
  items.forEach((it, i) => {
    const name = doc.splitTextToSize(it.name, cols[1]!.w - 1) as string[];
    if (y + name.length * 4 > 270) {
      doc.addPage();
      y = 18;
      header();
    }
    const qty = `${formatQty(it.qty)} ${plural(it.unit, it.qty.n === it.qty.d ? 1 : 2)}`;
    const values: Record<string, string> = {
      '#': String(i + 1),
      HSN: it.hsn,
      Batch: it.batchNo,
      Exp: exp(it.expiry),
      Qty: qty,
      MRP: formatINR(it.mrpPaise, { symbol: false }),
      'GST%': String(it.gstRate),
      Disc: it.discountPaise ? formatINR(it.discountPaise, { symbol: false }) : '',
      Amount: formatINR(it.amountPaise, { symbol: false }),
    };
    for (const c of cols) {
      const right = 'r' in c && c.r;
      if (c.h === 'Item') doc.text(name, c.x, y);
      else doc.text(values[c.h] ?? '', right ? c.x + c.w : c.x, y, { align: right ? 'right' : 'left' });
    }
    y += Math.max(1, name.length) * 4 + 1;
  });
  doc.line(M, y - 2, W - M, y - 2);
  y += 3;
  const tax = cgstSgst(bill.taxPaise);
  const totals: [string, string][] = [
    ['Gross (MRP)', rs(bill.grossPaise)],
    ...(bill.discountPaise ? ([['Discount', `- ${rs(bill.discountPaise)}`]] as [string, string][]) : []),
    ...(gst
      ? ([
          ['Taxable value', rs(bill.taxablePaise)],
          ['CGST (included)', rs(tax.cgst)],
          ['SGST (included)', rs(tax.sgst)],
        ] as [string, string][])
      : []),
    ['Round off', rs(bill.roundOffPaise)],
  ];
  if (y > 250) {
    doc.addPage();
    y = 18;
  }
  doc.setFontSize(9);
  for (const [k, v] of totals) {
    doc.text(k, W - M - 50, y);
    doc.text(v, W - M, y, { align: 'right' });
    y += 5;
  }
  doc.setFont('helvetica', 'bold').setFontSize(12);
  doc.text('Total', W - M - 50, y + 2);
  doc.text(rs(bill.totalPaise), W - M, y + 2, { align: 'right' });
  doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(90);
  doc.text(`Billed by ${bill.userName}. Prices are MRP, inclusive of GST. Thank you!`, M, 285);
  return doc.output('blob');
}
