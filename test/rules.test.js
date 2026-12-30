// Each test here is one sentence from Meta's pricing page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBill } from '../src/bill.js';
import { loadRates, buildRateIndex, resolveMarket } from '../src/rates.js';

const RATES = loadRates();
const INDEX = buildRateIndex(RATES);

function out(over = {}) {
  return {
    kind: 'out',
    id: over.id ?? null,
    ts: new Date(over.ts ?? '2026-10-15T10:00:00Z'),
    businessPhone: over.businessPhone ?? '201000000001',
    to: over.to ?? '201234567890',
    status: over.status ?? 'delivered',
    category: over.category ?? 'service',
    count: over.count ?? 1,
    template: over.template ?? null,
    pricingType: over.pricingType ?? null,
    subtype: over.subtype ?? null,
    billable: over.billable ?? null,
    ...('referral' in over ? { referral: over.referral } : {}),
  };
}

function inbound(over = {}) {
  return {
    kind: 'in',
    id: over.id ?? null,
    ts: new Date(over.ts ?? '2026-10-15T09:00:00Z'),
    businessPhone: over.businessPhone ?? '201000000001',
    from: over.from ?? '201234567890',
    status: 'received',
    referral: over.referral ?? false,
    count: 1,
  };
}

const bill = (events, options = {}, index = INDEX) => computeBill({ events, index, options: { timezone: 'UTC', ...options } });

function series(count, over = {}) {
  return Array.from({ length: count }, (_, i) => out({
    ...over,
    ts: over.ts ?? new Date(Date.UTC(2026, 9, 15, 10, 0, 0) + i * 60_000).toISOString(),
  }));
}

test('messages from customers are never charged', () => {
  const result = bill([inbound({ id: 'in1' }), inbound({ id: 'in2', from: '966501234567' })]);
  assert.equal(result.totals.inbound, 2);
  assert.equal(result.totals.costMicros, 0);
  assert.equal(result.lines.length, 0);
});

test('service messages were free before 1 October 2026 and did not touch the free tier', () => {
  const result = bill(series(1500, { ts: '2026-09-15T10:00:00Z' }));
  assert.equal(result.totals.free, 1500);
  assert.equal(result.totals.charged, 0);
  assert.equal(result.totals.costMicros, 0);
  assert.equal(result.freeTier.length, 0);
  assert.equal(result.lines.find((l) => l.reason === 'service_pre_oct').free, 1500);
});

test('the first 1,000 service messages each month are free, the rest are charged', () => {
  const result = bill(series(1500));
  assert.equal(result.totals.free, 1000);
  assert.equal(result.totals.charged, 500);
  assert.equal(result.totals.costMicros, 500 * 3600);
});

test('the free tier does not roll over: each month starts a fresh 1,000', () => {
  const october = series(1500, { ts: '2026-10-15T10:00:00Z' });
  const november = series(1500, { ts: '2026-11-15T10:00:00Z' }).map((e, i) => ({ ...e, id: `n${i}` }));
  const result = bill([...october, ...november]);
  assert.equal(result.totals.free, 2000);
  assert.equal(result.totals.charged, 1000);
  assert.deepEqual(result.freeTier.map((t) => [t.month, t.used, t.over]), [['2026-10', 1000, 500], ['2026-11', 1000, 500]]);
});

test('the free tier is per business phone number', () => {
  const a = series(1000, { businessPhone: '201000000001' });
  const b = series(1000, { businessPhone: '201000000002' }).map((e, i) => ({ ...e, id: `b${i}` }));
  const result = bill([...a, ...b]);
  assert.equal(result.totals.charged, 0);
  assert.equal(result.freeTier.length, 2);
});

test('utility templates inside the customer window were free before 1 October 2026', () => {
  const events = [
    inbound({ ts: '2026-09-15T09:00:00Z' }),
    out({ ts: '2026-09-15T10:00:00Z', category: 'utility', template: 'order_confirmed' }),
  ];
  const result = bill(events);
  assert.equal(result.totals.charged, 0);
  assert.equal(result.lines[0].reason, 'utility_csw_pre_oct');
});

test('the same utility template inside the window is charged from 1 October 2026', () => {
  const events = [
    inbound({ ts: '2026-10-15T09:00:00Z' }),
    out({ ts: '2026-10-15T10:00:00Z', category: 'utility', template: 'order_confirmed' }),
  ];
  const result = bill(events);
  assert.equal(result.totals.charged, 1);
  assert.equal(result.totals.costMicros, 3600);
});

test('utility outside the customer window was charged before 1 October too', () => {
  const result = bill([out({ ts: '2026-09-15T10:00:00Z', category: 'utility', template: 'order_confirmed' })]);
  assert.equal(result.totals.charged, 1);
});

test('an ad window is free for 7 days from the first reply, then it closes', () => {
  const referralAt = '2026-10-10T10:00:00Z';
  const events = [
    inbound({ ts: referralAt, referral: true, from: '201111111111' }),
    out({ to: '201111111111', ts: '2026-10-10T11:00:00Z', category: 'marketing', template: 'ad' }),
    out({ to: '201111111111', ts: '2026-10-17T10:30:00Z', category: 'marketing', template: 'ad' }),
    out({ to: '201111111111', ts: '2026-10-17T11:30:00Z', category: 'marketing', template: 'ad' }),
  ];
  const result = bill(events);
  assert.equal(result.totals.free, 2, 'the reply and the one inside 7 days');
  assert.equal(result.totals.charged, 1, 'the one after 7 days');
});

test('a reply to a customer who did not come from an ad gets no window', () => {
  const events = [
    inbound({ ts: '2026-10-10T10:00:00Z', from: '201111111111' }),
    out({ to: '201111111111', ts: '2026-10-10T11:00:00Z', category: 'marketing', template: 'promo' }),
  ];
  const result = bill(events);
  assert.equal(result.totals.charged, 1);
});

test('a message that only reached "sent" is not charged', () => {
  const result = bill([out({ status: 'sent', category: 'marketing' })]);
  assert.equal(result.totals.delivered, 0);
  assert.equal(result.totals.costMicros, 0);
  assert.equal(result.warnings.length, 1);
});

test('markets resolve from the country calling code the way Meta maps them', () => {
  const cases = [
    ['201234567890', 'Egypt'],
    ['+20 100 111 2223', 'Egypt'],
    ['00966501234567', 'Saudi Arabia'],
    ['971501234567', 'United Arab Emirates'],
    ['14155550100', 'North America'],
    ['18095550100', 'Rest of Latin America'],
    ['998901234567', 'Rest of Asia Pacific'],
    ['79161234567', 'Russia'],
    ['77771234567', 'Kazakhstan'],
    ['9991234567', 'Other'],
  ];
  for (const [phone, market] of cases) {
    assert.equal(resolveMarket(INDEX, phone)?.name, market, phone);
  }
});

test('an unknown market is priced at the "Other" rate', () => {
  const result = bill([out({ to: '9991234567', category: 'marketing' })]);
  assert.equal(result.totals.costMicros, 60400);
});

test('without an "Other" row the message is reported unpriced instead of free', () => {
  const rates = { ...RATES, markets: { ...RATES.markets } };
  delete rates.markets.Other;
  const index = buildRateIndex(rates);
  const result = bill([out({ to: '9991234567', category: 'marketing' })], {}, index);
  assert.equal(result.totals.unpriced, 1);
  assert.equal(result.totals.costMicros, 0);
  assert.ok(result.warnings.some((w) => /no rate/.test(w)));
});

test('authentication to another market is priced at the international rate', () => {
  const events = [out({ to: '966501234567', category: 'authentication', template: 'otp' })];
  const local = bill(events);
  const abroad = bill(events, { homeMarket: 'EG' });
  assert.equal(local.totals.costMicros, 10700);
  assert.equal(abroad.totals.costMicros, 59800);
  assert.equal(abroad.lines[0].rateCategory, 'authentication-international');
});

test('authentication in your own market stays at the local rate', () => {
  const result = bill([out({ to: '201234567890', category: 'authentication', template: 'otp' })], { homeMarket: 'EG' });
  assert.equal(result.totals.costMicros, 3600);
});

test('the month boundary follows the account timezone, not UTC', () => {
  // 23:30 UTC on 31 October is already 01:30 on 1 November in Cairo
  const events = series(1001, { ts: '2026-10-31T23:30:00Z' });
  const utc = bill(events);
  const cairo = bill(events, { timezone: 'Africa/Cairo' });
  assert.equal(utc.freeTier[0].month, '2026-10');
  assert.equal(cairo.freeTier[0].month, '2026-11');
});

test('a message with no category is priced as service and the report says so', () => {
  const event = { ...out(), category: undefined };
  const result = bill([event]);
  assert.equal(result.totals.uncategorized, 1);
  assert.equal(result.lines[0].category, 'service');
  assert.ok(result.warnings.some((w) => /no category/.test(w)));
});

test('Meta Business Agent messages are set aside, not priced per message', () => {
  const result = bill([out({ category: 'meta_business_agent' })]);
  assert.equal(result.totals.charged, 0);
  assert.equal(result.lines[0].reason, 'meta_business_agent');
});
