// The output is the product: it has to hold up in a narrow terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/cli.js';
import { computeBill } from '../src/bill.js';
import { buildAdvice } from '../src/advice.js';
import { renderText } from '../src/render.js';
import { loadRates, buildRateIndex } from '../src/rates.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HERO = fileURLToPath(new URL('../examples/october-usage.csv', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/october.ndjson', import.meta.url));

function text(...argv) {
  let stdout = '';
  run(argv, { stdout: (s) => { stdout += s; }, stderr: () => {} });
  return stdout;
}

function assertFits(output, label) {
  for (const line of output.split('\n')) {
    assert.ok(line.length <= 78, `${label}: ${line.length} columns: ${JSON.stringify(line)}`);
  }
}

test('no line is wider than 78 columns, on either example', () => {
  assertFits(text(HERO), 'usage export');
  assertFits(text(FIXTURE), 'webhook fixture');
});

test('the headline box is a box', () => {
  const lines = text(HERO).split('\n');
  const start = lines.findIndex((l) => l.startsWith('+---'));
  const end = lines.findIndex((l, i) => i > start && l.startsWith('+---'));
  const top = lines[start];
  const bottom = lines[end];
  assert.equal(top, bottom);
  assert.ok(end - start >= 3, 'the box has content');
  assert.match(lines[start + 1], /TOTAL BILL {3}\$1,915\.07/);
  for (const line of lines.slice(start + 1, end)) {
    assert.equal(line.length, top.length, `box row not padded: ${JSON.stringify(line)}`);
    assert.ok(line.startsWith('|') && line.endsWith('|'));
  }
});

test('the ledger columns line up with their headers', () => {
  const lines = text(HERO).split('\n');
  const header = lines.find((l) => l.includes('LINE ITEM'));
  const costEnd = header.indexOf('COST') + 'COST'.length;
  const rateEnd = header.indexOf('RATE') + 'RATE'.length;
  const row = lines.find((l) => l.includes('Marketing - Egypt'));
  assert.equal(row.length >= costEnd, true);
  assert.equal(row.slice(rateEnd - 4, rateEnd).trim().length > 0, true);
  assert.match(row.slice(rateEnd - 6, rateEnd), /0\.0644/);
  assert.match(row.trimEnd().slice(-9), /\$1,571\.36/);
});

test('a market name too long for the column wraps instead of overflowing', () => {
  const index = buildRateIndex(loadRates());
  const events = [{
    kind: 'out', id: null, ts: new Date('2026-10-15T10:00:00Z'), businessPhone: '201000000001',
    to: '355691234567', status: 'delivered', category: 'authentication', count: 1, template: 'otp',
  }];
  const bill = computeBill({ events, index, options: { timezone: 'UTC' } });
  const output = renderText(bill, buildAdvice(bill), { version: '0.0.0', input: { label: 'x', format: 'y' } });
  assertFits(output, 'long market');
  assert.match(output, /Authentication - Rest of Central & Eastern Europe/);
  assert.match(output, /\$0\.0212/);
});

test('the json output carries the same total as the text', () => {
  const textTotal = text(HERO).match(/TOTAL BILL {3}\$([\d,]+\.\d\d)/)[1].replace(/,/g, '');
  const json = JSON.parse(text(HERO, '--json'));
  assert.equal(json.totals.cost.toFixed(2), Number(textTotal).toFixed(2));
});

// ---- the invoice audit sections

const NOVEMBER = fileURLToPath(new URL('../examples/november-usage.csv', import.meta.url));
const AUDIT = [
  NOVEMBER, '--compare', HERO, '--provider', 'twilio', '--compare-providers',
  '--invoice-meta', '2704.55', '--invoice-total', '3889.20', '--tax', '14',
];

test('the audit report fits in 78 columns with every section on', () => {
  assertFits(text(...AUDIT), 'audit report');
});

test('the audit report has the provider, the invoice and the change', () => {
  const output = text(...AUDIT);
  for (const heading of ['PROVIDER FEES', 'RECONCILIATION WITH YOUR INVOICE', 'WHAT CHANGED SINCE 2026-10', 'WHAT THIS MONTH WOULD COST ELSEWHERE']) {
    assert.match(output, new RegExp(heading));
  }
  assert.match(output, /WITH TWILIO FEES/);
});

test('a tiered bill shows the tier in the ledger and its own section', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-render-'));
  const path = join(dir, 'big.csv');
  writeFileSync(path, [
    'month,category,market,count,business_phone,direction',
    '2026-10,utility,EG,150000,+201000000001,out',
  ].join('\n'));
  const output = text(path);
  assert.match(output, /VOLUME TIERS/);
  assert.match(output, /Utility - Egypt \(tier 2, -5%\)/);
  assertFits(output, 'tiered bill');
});
