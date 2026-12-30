// The CLI surface added for the invoice audit: providers, the invoice itself
// and the month-over-month comparison.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/cli.js';

const NOVEMBER = fileURLToPath(new URL('../examples/november-usage.csv', import.meta.url));
const OCTOBER = fileURLToPath(new URL('../examples/october-usage.csv', import.meta.url));

function call(argv) {
  let stdout = '';
  let stderr = '';
  const code = run(argv, { stdout: (s) => { stdout += s; }, stderr: (s) => { stderr += s; } });
  return { code, stdout, stderr };
}

function json(argv) {
  const { code, stdout, stderr } = call([...argv, '--json']);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

test('--provider adds the provider ledger and the invoice total', () => {
  const { code, stdout } = call([NOVEMBER, '--provider', 'twilio']);
  assert.equal(code, 0);
  assert.match(stdout, /WITH TWILIO FEES/);
  assert.match(stdout, /PROVIDER FEES/);
  assert.match(stdout, /INVOICE BEFORE TAX/);
  assert.match(stdout, /messages from customers/);
});

test('--provider is in the JSON with the fees itemised', () => {
  const data = json([NOVEMBER, '--provider', 'twilio']);
  assert.equal(data.provider.name, 'Twilio');
  assert.equal(data.provider.fees.length, 2);
  assert.equal(data.provider.invoiceMicros, data.totals.costMicros + data.provider.totalMicros);
  assert.equal(data.totals.invoiceMicros, data.provider.invoiceMicros);
});

test('--compare-providers prices this month on each provider', () => {
  const data = json([NOVEMBER, '--provider', 'twilio', '--compare-providers']);
  const modelled = data.providerComparison.filter((r) => r.modelled);
  assert.ok(modelled.length >= 3);
  assert.equal(modelled[0].key, 'meta-direct');
  const { stdout } = call([NOVEMBER, '--compare-providers']);
  assert.match(stdout, /WHAT THIS MONTH WOULD COST ELSEWHERE/);
  assert.match(stdout, /Not modelled here: Infobip, respond\.io, Wati/);
});

test('--invoice-total reconciles the log against the invoice', () => {
  const data = json([NOVEMBER, '--provider', 'twilio', '--invoice-total', '3868.17', '--tax', '14']);
  assert.equal(data.reconciliation.status, 'match');
  assert.equal(data.reconciliation.taxPct, 14);
  const { stdout } = call([NOVEMBER, '--provider', 'twilio', '--invoice-total', '3868.17', '--tax', '14']);
  assert.match(stdout, /RECONCILIATION WITH YOUR INVOICE/);
  assert.match(stdout, /difference \(within rounding\)/);
});

test('an invoice that does not match names the gap and the causes', () => {
  const data = json([NOVEMBER, '--provider', 'twilio', '--invoice-total', '3889.20', '--tax', '14', '--invoice-meta', '2704.55']);
  assert.equal(data.reconciliation.status, 'invoice-higher');
  assert.equal(data.reconciliation.differenceMicros, 3889.20 * 1e6 - data.reconciliation.expectedMicros);
  assert.equal(data.reconciliation.metaGapMicros, 2704.55 * 1e6 - data.reconciliation.metaMicros);
  assert.ok(data.reconciliation.metaGapMessages > 0);
  const { stdout } = call([NOVEMBER, '--provider', 'twilio', '--invoice-total', '3889.20', '--tax', '14']);
  assert.match(stdout, /difference, unexplained/);
});

test('an invoice in another currency without --fx says so instead of guessing', () => {
  const data = json([NOVEMBER, '--invoice-total', '50000', '--invoice-currency', 'EGP']);
  assert.equal(data.reconciliation.status, 'missing-fx');
  const { stdout } = call([NOVEMBER, '--invoice-total', '50000', '--invoice-currency', 'EGP']);
  assert.match(stdout, /pass --fx/);
});

test('--compare shows what moved and why', () => {
  const data = json([NOVEMBER, '--compare', OCTOBER]);
  assert.equal(data.comparison.deltaMicros, data.totals.costMicros - data.comparison.previous.costMicros);
  assert.equal(data.comparison.effects.volumeMicros + data.comparison.effects.rateMicros + data.comparison.effects.otherMicros,
    data.comparison.deltaMicros);
  const { stdout } = call([NOVEMBER, '--compare', OCTOBER]);
  assert.match(stdout, /WHAT CHANGED SINCE 2026-10/);
  assert.match(stdout, /from volume/);
});

test('--no-tiers changes the total on a volume large enough for a discount', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-tiers-'));
  const path = join(dir, 'big.csv');
  writeFileSync(path, [
    'month,category,market,count,business_phone,direction',
    '2026-10,utility,EG,150000,+201000000001,out',
  ].join('\n'));
  const withTiers = json([path]);
  const without = json([path, '--no-tiers']);
  assert.equal(without.totals.costMicros, 150000 * 3600);
  assert.equal(withTiers.totals.costMicros, 100000 * 3600 + 50000 * 3400);
  assert.equal(withTiers.volumeTiers[0].savedMicros, 50000 * 200);
  const { stdout } = call([path]);
  assert.match(stdout, /VOLUME TIERS/);
  assert.match(stdout, /Utility - Egypt \(tier 2, -5%\)/);
});

test('an unknown provider fails loudly', () => {
  const { code, stderr } = call([NOVEMBER, '--provider', 'nope']);
  assert.equal(code, 1);
  assert.match(stderr, /unknown provider "nope"/);
});

test('bad invoice flags are usage errors', () => {
  assert.equal(call([NOVEMBER, '--invoice-total', 'lots']).code, 2);
  assert.equal(call([NOVEMBER, '--tax', '140']).code, 2);
  assert.equal(call([NOVEMBER, '--invoice-currency', 'POUNDS']).code, 2);
});

test('--help documents the new flags', () => {
  const { stdout } = call(['--help']);
  for (const flag of ['--provider', '--invoice-total', '--compare', '--no-tiers', '--compare-providers']) {
    assert.match(stdout, new RegExp(flag));
  }
});
