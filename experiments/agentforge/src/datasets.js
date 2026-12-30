/**
 * Synthetic SMB Q1 & Q2 invoice/PO reconciliation datasets.
 * Zero real customer/PII data. Covers:
 *   - Exact match
 *   - Vendor alias normalization (LLC / Inc / Co.)
 *   - Split / partial PO shipments (2 invoices closing 1 PO)
 *   - Freight variance within & over tolerance
 *   - Planted duplicate invoice
 *   - Unmatched invoice (missing PO)
 *   - Floating-point trap amounts ($0.10 + $0.20 = $0.30 exact cents!)
 *   - CSV formula injection cell (=HYPERLINK(...)) neutralized on export
 */

export const Q1_POS_CSV = `po_number,vendor,amount,po_date
PO-101,Acme Supplies LLC,1240.00,2026-01-04
PO-102,Northwind Freight Inc.,380.00,2026-01-08
PO-103,Oakridge Paper Co.,615.20,2026-01-12
PO-104,Beacon Electronics LLC,1000.00,2026-01-15
PO-105,Precision Fasteners,0.30,2026-01-18
PO-106,Cedar Valley Printing,450.00,2026-01-20`;

export const Q1_INVOICES_CSV = `invoice_number,vendor,po_number,amount,invoice_date,memo
INV-2001,Acme Supplies Co.,PO-101,1240.00,2026-01-10,Standard restock
INV-2002,Northwind Freight,PO-102,381.50,2026-01-14,Freight fuel surcharge
INV-2003,Oakridge Paper,PO-103,615.20,2026-01-16,Copy paper batch A
INV-2003,Oakridge Paper,PO-103,615.20,2026-01-16,Duplicate re-send
INV-2004,Beacon Electronics,PO-104,600.00,2026-01-19,Split shipment 1 of 2
INV-2005,Beacon Electronics LLC,PO-104,400.00,2026-01-24,Split shipment 2 of 2
INV-2006,Precision Fasteners Inc,PO-105,0.10,2026-01-25,Washers part 1
INV-2007,Precision Fasteners LLC,PO-105,0.20,2026-01-25,Washers part 2
INV-2008,Cedar Valley Printing,PO-106,468.00,2026-01-27,Rush shipping variance
INV-2009,Summit Hardware,,219.40,2026-01-29,"=HYPERLINK(""https://example.invalid"",""check"")"`;

export const Q2_POS_CSV = `po_number,vendor,amount,po_date
PO-201,Acme Supplies LLC,890.00,2026-04-02
PO-202,Oakridge Paper Co.,310.75,2026-04-05
PO-203,Beacon Electronics LLC,1500.00,2026-04-11
PO-204,Northwind Freight Inc.,240.00,2026-04-14`;

export const Q2_INVOICES_CSV = `invoice_number,vendor,po_number,amount,invoice_date,memo
INV-3001,Acme Supplies,PO-201,890.00,2026-04-06,Q2 supplies
INV-3002,Oakridge Paper Co,PO-202,311.50,2026-04-09,Small tax rounding
INV-3003,Beacon Electronics,PO-203,900.00,2026-04-15,Partial delivery A
INV-3004,Beacon Electronics LLC,PO-203,600.00,2026-04-21,Partial delivery B
INV-3004,Beacon Electronics LLC,PO-203,600.00,2026-04-21,Duplicate EDI notice
INV-3005,Northwind Freight,PO-204,240.00,2026-04-25,Exact freight
INV-3006,Harbor Janitorial,,145.00,2026-04-28,+123-check-po`;

export function generateSyntheticBatch(count) {
  const poRows = ['po_number,vendor,amount,po_date'];
  const invRows = ['invoice_number,vendor,po_number,amount,invoice_date,memo'];
  const vendors = ['Acme Supplies LLC', 'Northwind Freight Inc.', 'Oakridge Paper Co.', 'Beacon Electronics LLC'];
  for (let i = 1; i <= count; i += 1) {
    const v = vendors[i % vendors.length];
    const poNum = `PO-${10000 + i}`;
    const cents = 1000 + ((i * 73) % 90000);
    const amt = (cents / 100).toFixed(2);
    poRows.push(`${poNum},${v},${amt},2026-01-05`);
    const variance = i % 17 === 0 ? 150 : 0;
    const invAmt = ((cents + variance) / 100).toFixed(2);
    invRows.push(`INV-${20000 + i},${v},${poNum},${invAmt},2026-01-10,bench row ${i}`);
  }
  return { posCsv: poRows.join('\n'), invoicesCsv: invRows.join('\n') };
}
