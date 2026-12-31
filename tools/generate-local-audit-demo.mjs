#!/usr/bin/env node
/**
 * Deterministic synthetic demo datasets for WT-002 Local Audit Desk.
 * All records are fictional and generated locally; no real business data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'experiments', 'local-audit-desk', 'datasets');
fs.mkdirSync(OUT, { recursive: true });

let seed = 0x5eed1234;
function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
}
function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }
function pad(n, w) { return String(n).padStart(w, '0'); }
function isoDate(base, dayOffset) {
  const d = new Date(Date.UTC(base[0], base[1] - 1, base[2] + dayOffset));
  return d.toISOString().slice(0, 10);
}
function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function writeCsv(name, headers, rows) {
  const lines = [headers.join(',')];
  for (const row of rows) lines.push(headers.map((h) => csvEscape(row[h])).join(','));
  fs.writeFileSync(path.join(OUT, name), lines.join('\n') + '\n', 'utf8');
}

const customers = [
  { customer_id: 'C001', name: 'Northwind Traders', segment: 'Mid-Market', industry: 'Wholesale', region: 'Central', owner: 'Maya Chen', signup: '2023-03-14', credit: 50000 },
  { customer_id: 'C002', name: 'Blue Harbor Foods', segment: 'SMB', industry: 'Food Service', region: 'East', owner: 'Maya Chen', signup: '2023-08-02', credit: 18000 },
  { customer_id: 'C003', name: 'Cedar & Co Studio', segment: 'SMB', industry: 'Design', region: 'West', owner: 'Jon Bell', signup: '2024-01-19', credit: 12000 },
  { customer_id: 'C004', name: 'Delta Print Shop', segment: 'SMB', industry: 'Printing', region: 'East', owner: 'Priya Nair', signup: '2024-04-07', credit: 22000 },
  { customer_id: 'C005', name: 'Elm Street Bakery', segment: 'SMB', industry: 'Food Service', region: 'Central', owner: 'Jon Bell', signup: '2024-02-11', credit: 9000 },
  { customer_id: 'C006', name: 'Fieldstone Clinic', segment: 'Mid-Market', industry: 'Healthcare', region: 'East', owner: 'Priya Nair', signup: '2022-11-30', credit: 65000 },
  { customer_id: 'C007', name: 'Granite Works', segment: 'Mid-Market', industry: 'Construction', region: 'West', owner: 'Maya Chen', signup: '2023-06-23', credit: 42000 },
  { customer_id: 'C008', name: 'Harborview Hotels', segment: 'Enterprise', industry: 'Hospitality', region: 'West', owner: 'Jon Bell', signup: '2022-05-16', credit: 120000 },
  { customer_id: 'C009', name: 'Ironwood Labs', segment: 'Mid-Market', industry: 'Technology', region: 'Central', owner: 'Priya Nair', signup: '2023-10-09', credit: 55000 },
  { customer_id: 'C010', name: 'Juniper Design', segment: 'SMB', industry: 'Design', region: 'West', owner: 'Maya Chen', signup: '2024-05-28', credit: 15000 },
  { customer_id: 'C011', name: 'Kestrel Logistics', segment: 'Enterprise', industry: 'Logistics', region: 'Central', owner: 'Jon Bell', signup: '2021-09-12', credit: 95000 },
  { customer_id: 'C012', name: 'Lakeside Dental', segment: 'SMB', industry: 'Healthcare', region: 'East', owner: 'Priya Nair', signup: '2024-07-03', credit: 20000 },
];

const products = [
  { sku: 'SKU-101', product: 'Starter Kit', price: 149.0, cost: 82.5, category: 'Hardware' },
  { sku: 'SKU-102', product: 'Pro Subscription', price: 399.0, cost: 120.0, category: 'Subscription' },
  { sku: 'SKU-103', product: 'Support Hours', price: 120.0, cost: 55.0, category: 'Services' },
  { sku: 'SKU-104', product: 'Training Session', price: 260.0, cost: 110.0, category: 'Services' },
  { sku: 'SKU-105', product: 'Add-on Pack', price: 75.0, cost: 31.0, category: 'Hardware' },
  { sku: 'SKU-106', product: 'Analytics Module', price: 210.0, cost: 48.0, category: 'Software' },
  { sku: 'SKU-107', product: 'Audit Seat', price: 180.0, cost: 44.0, category: 'Software' },
  { sku: 'SKU-108', product: 'Onboarding Package', price: 620.0, cost: 290.0, category: 'Services' },
];

const reps = ['A. Rivera', 'B. Okafor', 'D. Patel', 'E. Larson'];
const sales = [];
for (let i = 1; i <= 150; i += 1) {
  const cust = pick(customers.slice(0, 10));
  const prod = pick(products);
  const qty = 1 + Math.floor(rand() * 12);
  const discount = pick([0, 0, 0, 5, 10, 15]);
  const day = Math.floor(rand() * 355);
  let q = qty;
  if (i === 143) q = 42; // noticeable but legitimate large order
  sales.push({
    order_id: 1000 + i,
    order_date: isoDate([2025, 1, 3], day),
    customer_id: cust.customer_id,
    region: cust.region,
    product: prod.product,
    quantity: q,
    unit_price: prod.price.toFixed(2),
    unit_cost: prod.cost.toFixed(2),
    discount_pct: discount.toFixed(2),
    sales_rep: pick(reps),
  });
}
writeCsv('sales_orders.csv', ['order_id', 'order_date', 'customer_id', 'region', 'product', 'quantity', 'unit_price', 'unit_cost', 'discount_pct', 'sales_rep'], sales);

const warehouses = ['East', 'Central', 'West'];
const inventory = [];
let invId = 0;
for (const snapshot of ['2025-11-30', '2025-12-31']) {
  for (const sku of products) {
    for (const wh of warehouses) {
      invId += 1;
      const systemQty = 40 + Math.floor(rand() * 260);
      let variance = 0;
      if (invId % 11 === 0) variance = -1 * (3 + Math.floor(rand() * 14));
      else if (invId % 13 === 0) variance = 2 + Math.floor(rand() * 9);
      else if (invId % 29 === 0) variance = -25;
      inventory.push({
        snapshot_date: snapshot,
        warehouse: wh,
        sku: sku.sku,
        product_name: sku.product,
        category: sku.category,
        system_qty: systemQty,
        counted_qty: systemQty + variance,
        unit_cost: sku.cost.toFixed(2),
        reorder_point: 35,
      });
    }
  }
}
writeCsv('inventory_snapshots.csv', ['snapshot_date', 'warehouse', 'sku', 'product_name', 'category', 'system_qty', 'counted_qty', 'unit_cost', 'reorder_point'], inventory);

const vendors = ['Apex Office Supply', 'Beacon Utilities', 'Cedar Ridge Logistics', 'Dominion Cloud', 'Eastgate Insurance', 'Fairmont Payroll'];
const accounts = ['Operating', 'Inventory', 'Software', 'Payroll', 'Facilities', 'Travel'];
const ledger = [];
let txnNo = 0;
function addTxn(date, account, vendor, amount, method, memo, manual, ref) {
  txnNo += 1;
  ledger.push({
    txn_id: `TXN-${pad(txnNo, 4)}`,
    txn_date: date,
    account,
    vendor,
    amount: Number(amount).toFixed(2),
    currency: 'USD',
    invoice_ref: ref,
    payment_method: method,
    memo,
    is_manual: manual ? 'true' : 'false',
  });
}
for (let i = 0; i < 96; i += 1) {
  const vendor = pick(vendors);
  const account = pick(accounts);
  const base = 180 + Math.floor(rand() * 2400) / 1;
  const method = pick(['ACH', 'ACH', 'Card', 'Wire']);
  const manual = i % 17 === 0;
  addTxn(
    isoDate([2025, 1, 6], Math.floor(rand() * 350)),
    account,
    vendor,
    base,
    method,
    manual ? 'Manual journal entry' : 'Recurring vendor payment',
    manual,
    `INV-${2025}-${pad(1000 + i, 4)}`,
  );
}
// Intentional duplicate payment candidates (same vendor, amount, invoice_ref, close dates)
const dupDay = isoDate([2025, 3, 4], 0);
addTxn('2025-03-04', 'Operating', 'Cedar Ridge Logistics', 1840.0, 'ACH', 'Freight invoice', false, 'INV-DUP-001');
addTxn('2025-03-05', 'Operating', 'Cedar Ridge Logistics', 1840.0, 'ACH', 'Freight invoice resubmitted', false, 'INV-DUP-001');
addTxn('2025-03-06', 'Operating', 'Cedar Ridge Logistics', 1840.0, 'ACH', 'Freight invoice resubmitted 2', false, 'INV-DUP-001');
addTxn('2025-06-12', 'Software', 'Dominion Cloud', 2499.0, 'Card', 'Annual platform renewal', false, 'INV-DUP-002');
addTxn('2025-06-12', 'Software', 'Dominion Cloud', 2499.0, 'Card', 'Annual platform renewal', false, 'INV-DUP-002');
// Intentional anomalies
addTxn('2025-08-19', 'Facilities', 'Beacon Utilities', 12850.0, 'Wire', 'Deposit reconciliation adjustment', true, 'INV-ANO-001');
addTxn('2025-09-02', 'Operating', 'Apex Office Supply', 5000.0, 'Card', 'Round-number supply order', true, 'INV-ANO-002');
addTxn('2025-11-21', 'Travel', 'Fairmont Payroll', 7420.5, 'Wire', 'Conference and travel settlement', true, 'INV-ANO-003');
writeCsv('ledger_transactions.csv', ['txn_id', 'txn_date', 'account', 'vendor', 'amount', 'currency', 'invoice_ref', 'payment_method', 'memo', 'is_manual'], ledger);

const crm = customers.map((c, idx) => ({
  customer_id: c.customer_id,
  customer_name: c.name,
  segment: c.segment,
  industry: c.industry,
  region: c.region,
  account_owner: c.owner,
  signup_date: c.signup,
  credit_limit: c.credit,
  account_status: idx === 11 ? 'review' : 'active',
}));
fs.writeFileSync(path.join(OUT, 'crm_accounts.json'), JSON.stringify(crm, null, 2) + '\n', 'utf8');

const profiles = customers.map((c, idx) => ({
  customer_id: c.customer_id,
  loyalty_tier: idx % 5 === 0 ? 'Gold' : idx % 2 === 0 ? 'Silver' : 'Bronze',
  acquisition_channel: ['Referral', 'Website', 'Event', 'Partner'][idx % 4],
  churn_risk_score: 10 + ((idx * 17) % 76),
  last_contact_date: isoDate([2025, 12, 28], -((idx * 9) % 60)),
}));
// Parquet is generated separately from the same deterministic profile rows via DuckDB-Wasm.
const sourceOut = path.join(ROOT, 'tools', 'sources');
fs.mkdirSync(sourceOut, { recursive: true });
fs.writeFileSync(path.join(sourceOut, 'local-audit-customer-profiles.source.json'), JSON.stringify(profiles, null, 2) + '\n', 'utf8');

console.log('Wrote synthetic demo datasets to', OUT);
console.log({ sales: sales.length, inventory: inventory.length, ledger: ledger.length, crm: crm.length, profiles: profiles.length });
