// Reconciling the log with the invoice that was actually paid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billOf, agg } from './helpers.js';
import { reconcile, parseInvoiceTotal, parseTaxPct, parseFx } from '../src/invoice.js';
import { loadProviders, findProvider, computeProviderFees } from '../src/providers.js';

const store = loadProviders();

function setup() {
  const bill = billOf([agg('EG', 'marketing', 10000, '2026-10')]);
  const provider = computeProviderFees(findProvider(store, 'twilio'), bill);
  return { bill, provider };
}

test('an invoice that matches the log is reported as a match', () => {
  const { bill, provider } = setup();
  const expected = bill.totals.costMicros + provider.totalMicros;
  const recon = reconcile({ bill, provider, invoice: { totalMicros: expected, currency: 'USD', fx: 1 } });
  assert.equal(recon.status, 'match');
  assert.equal(recon.differenceMicros, 0);
  assert.deepEqual(recon.unexplainedCauses, []);
});

test('rounding inside a cent is still a match', () => {
  const { bill, provider } = setup();
  const expected = bill.totals.costMicros + provider.totalMicros;
  const recon = reconcile({ bill, provider, invoice: { totalMicros: expected + 4000, currency: 'USD', fx: 1 } });
  assert.equal(recon.status, 'match');
});

test('an invoice above the log is flagged, with the causes to check', () => {
  const { bill, provider } = setup();
  const expected = bill.totals.costMicros + provider.totalMicros;
  const recon = reconcile({ bill, provider, invoice: { totalMicros: expected + 50_000_000, currency: 'USD', fx: 1 } });
  assert.equal(recon.status, 'invoice-higher');
  assert.equal(recon.differenceMicros, 50_000_000);
  assert.ok(recon.unexplainedCauses.length >= 2);
  assert.match(recon.unexplainedCauses.join(' '), /tax|charges outside this log|provider add-ons/);
});

test('an invoice below the log points at credits instead', () => {
  const { bill } = setup();
  const recon = reconcile({ bill, provider: null, invoice: { totalMicros: 1, currency: 'USD', fx: 1 } });
  assert.equal(recon.status, 'invoice-lower');
  assert.match(recon.unexplainedCauses.join(' '), /credits/);
});

test('currency and tax are applied before the comparison', () => {
  const { bill, provider } = setup();
  const subtotal = bill.totals.costMicros + provider.totalMicros;
  const fx = 48.5;
  const taxPct = 14;
  const expected = Math.round(subtotal * fx);
  const withTax = expected + Math.round(expected * (taxPct / 100));
  const recon = reconcile({ bill, provider, invoice: { totalMicros: withTax, currency: 'EGP', fx, taxPct } });
  assert.equal(recon.status, 'match');
  assert.equal(recon.expectedMicros, withTax);
  assert.equal(recon.taxMicros, Math.round(expected * 0.14));
  const labels = recon.lines.map((l) => l.id);
  assert.deepEqual(labels, ['meta', 'provider', 'subtotal', 'tax', 'expected']);
});

test('the lines are all in the invoice currency', () => {
  const { bill, provider } = setup();
  const recon = reconcile({
    bill, provider,
    invoice: { totalMicros: 1, currency: 'EGP', fx: 50, taxPct: 0 },
  });
  const meta = recon.lines.find((l) => l.id === 'meta');
  assert.equal(meta.amountMicros, Math.round(bill.totals.costMicros * 50));
});

test('an invoice in another currency without a rate says what is missing', () => {
  const { bill } = setup();
  const recon = reconcile({ bill, provider: null, invoice: { totalMicros: 1000, currency: 'EGP', fx: null } });
  assert.equal(recon.status, 'missing-fx');
  assert.match(recon.message, /--fx/);
});

test('no invoice, no reconciliation', () => {
  const { bill } = setup();
  assert.equal(reconcile({ bill, provider: null, invoice: { totalMicros: null } }), null);
});

test('invoice amounts are parsed the way people write them', () => {
  assert.equal(parseInvoiceTotal('$2,027.44'), 2_027_440_000);
  assert.equal(parseInvoiceTotal('3889.20'), 3_889_200_000);
  assert.equal(parseInvoiceTotal(null), null);
  assert.throws(() => parseInvoiceTotal('about two thousand'), /needs a number/);
});

test('tax and fx reject nonsense', () => {
  assert.equal(parseTaxPct('14'), 14);
  assert.equal(parseTaxPct('14%'), 14);
  assert.equal(parseTaxPct(null), 0);
  assert.throws(() => parseTaxPct('140'), /between 0 and 100/);
  assert.equal(parseFx('48.5'), 48.5);
  assert.throws(() => parseFx('0'), /positive/);
});
