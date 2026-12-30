// The provider's share of the invoice. Meta's rates are only part of what a
// business pays, and the invoice almost always comes from a provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { billOf, agg, out, inbound } from './helpers.js';
import { loadProviders, findProvider, computeProviderFees, compareProviders } from '../src/providers.js';

const store = loadProviders();

test('Twilio charges per message in both directions and per failure', () => {
  const bill = billOf([
    out({ category: 'marketing', count: 1 }),
    out({ category: 'marketing', status: 'failed' }),
    inbound({}),
  ]);
  const fees = computeProviderFees(findProvider(store, 'twilio'), bill);
  assert.equal(fees.counts.outbound, 2, 'a failed message is still processed by the provider');
  assert.equal(fees.counts.inbound, 1);
  assert.equal(fees.counts.failed, 1);
  assert.equal(fees.totalMicros, 2 * 5000 + 5000 + 1000);
  assert.equal(fees.invoiceMicros, bill.totals.costMicros + fees.totalMicros);
});

test('a message that only reached sent is not charged by Meta but is processed by the provider', () => {
  const bill = billOf([out({ category: 'marketing', status: 'sent' })]);
  assert.equal(bill.totals.costMicros, 0);
  const fees = computeProviderFees(findProvider(store, 'twilio'), bill);
  assert.equal(fees.totalMicros, 5000);
});

test('360dialog charges a plan fee per number and a surcharge on marketing', () => {
  const bill = billOf([
    agg('EG', 'marketing', 1000, '2026-10', { businessPhone: '201000000001' }),
    agg('EG', 'marketing', 1000, '2026-10', { businessPhone: '201000000002' }),
  ]);
  const fees = computeProviderFees(findProvider(store, '360dialog'), bill);
  assert.equal(fees.counts.numbers, 2);
  const plan = fees.fees.find((f) => f.id === 'plan');
  const surcharge = fees.fees.find((f) => f.id === 'marketing-surcharge');
  assert.equal(plan.amountMicros, 2 * 59_000_000);
  assert.equal(surcharge.amountMicros, Math.round(bill.totals.costMicros * 0.07));
});

test('a provider with no fee adds nothing', () => {
  const bill = billOf([agg('EG', 'marketing', 1000)]);
  const fees = computeProviderFees(findProvider(store, 'meta-direct'), bill);
  assert.equal(fees.totalMicros, 0);
  assert.equal(fees.invoiceMicros, bill.totals.costMicros);
  assert.equal(fees.fees.length, 0);
});

test('the provider is named and sourced so a reader can check the fee', () => {
  const bill = billOf([agg('EG', 'marketing', 1000)]);
  const fees = computeProviderFees(findProvider(store, 'twilio'), bill);
  assert.equal(fees.name, 'Twilio');
  assert.match(fees.source, /twilio\.com/);
  assert.match(fees.note, /0\.005/);
});

test('every provider in the file is either modelled or explains why not', () => {
  for (const [key, provider] of Object.entries(store.providers)) {
    assert.ok(provider.name, `${key} has no name`);
    assert.ok(provider.source, `${key} has no source`);
    if (provider.modelled === false) assert.ok(provider.note, `${key} must say why it is not modelled`);
  }
});

test('the comparison prices this bill on every modelled provider, cheapest first', () => {
  const bill = billOf([agg('EG', 'marketing', 10000), inbound({}), inbound({})]);
  const rows = compareProviders(store, bill);
  const modelled = rows.filter((r) => r.modelled);
  assert.ok(modelled.length >= 3);
  for (let i = 1; i < modelled.length; i += 1) {
    assert.ok(modelled[i].invoiceMicros >= modelled[i - 1].invoiceMicros, 'sorted by invoice');
  }
  assert.equal(modelled[0].key, 'meta-direct');
  assert.equal(rows.filter((r) => !r.modelled).length, 3);
  assert.ok(rows.filter((r) => !r.modelled).every((r) => r.invoiceMicros === null));
});

test('an unknown provider is a clear error, not a silent zero', () => {
  assert.throws(() => findProvider(store, 'nope'), /unknown provider "nope"/);
  assert.throws(() => findProvider(store, 'nope'), /twilio/);
});

test('a provider file of your own replaces the shipped numbers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-provider-'));
  const path = join(dir, 'providers.json');
  writeFileSync(path, JSON.stringify({
    providers: {
      mine: {
        name: 'My BSP', modelled: true, perMessageOut: 0.02, perMessageIn: 0,
        perFailedMessage: 0, monthlyPerNumber: 10, marketingSurchargePct: 0,
        source: 'contract', note: 'negotiated',
      },
    },
  }));
  const custom = loadProviders(path);
  const bill = billOf([out({ category: 'marketing' }), out({ category: 'marketing' })]);
  const fees = computeProviderFees(findProvider(custom, 'mine'), bill);
  assert.equal(fees.totalMicros, 2 * 20_000 + 10_000_000);
});

test('a broken provider file says what is wrong', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-provider-'));
  const path = join(dir, 'providers.json');
  writeFileSync(path, JSON.stringify({ providers: { bad: { name: 'Bad', modelled: true, perMessageOut: -1 } } }));
  assert.throws(() => loadProviders(path), /invalid perMessageOut/);
});
