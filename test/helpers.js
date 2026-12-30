// Shared builders for the tests. Not a test file: the runner only picks up
// test/*.test.js.
import { loadRates, buildRateBook } from '../src/rates.js';
import { computeBill } from '../src/bill.js';

export const BOOK = buildRateBook(loadRates());

export function billOf(events, options = {}) {
  return computeBill({ events, book: BOOK, options: { timezone: 'UTC', ...options } });
}

let counter = 0;

export function out(over = {}) {
  counter += 1;
  return {
    kind: 'out',
    id: over.id ?? `m${counter}`,
    ts: over.ts instanceof Date ? over.ts : new Date(over.ts ?? '2026-10-15T10:00:00Z'),
    businessPhone: over.businessPhone ?? '201000000001',
    to: over.to ?? '201234567890',
    status: over.status ?? 'delivered',
    category: over.category ?? 'service',
    count: over.count ?? 1,
    template: over.template ?? null,
    pricingType: over.pricingType ?? null,
    subtype: over.subtype ?? null,
    billable: over.billable ?? null,
    ...(over.referralSource ? { referralSource: over.referralSource } : {}),
  };
}

export function inbound(over = {}) {
  counter += 1;
  return {
    kind: 'in',
    id: over.id ?? `in${counter}`,
    ts: over.ts instanceof Date ? over.ts : new Date(over.ts ?? '2026-10-15T09:00:00Z'),
    businessPhone: over.businessPhone ?? '201000000001',
    from: over.from ?? '201234567890',
    status: 'received',
    referral: over.referral ?? false,
    referralSource: over.referralSource ?? null,
    count: 1,
  };
}

// One rolled-up row, the shape a usage export gives: a month, a market and a
// count, with no per-message timestamps.
export function agg(market, category, count, month = '2026-10', over = {}) {
  return {
    kind: 'agg',
    id: null,
    ts: new Date(`${month}-01T00:00:00Z`),
    monthOnly: true,
    businessPhone: over.businessPhone ?? '201000000001',
    market,
    category,
    count,
    template: over.template ?? null,
    direction: 'out',
    pricingType: null,
  };
}

export function series(count, over = {}) {
  return Array.from({ length: count }, (_, i) => out({
    ...over,
    ts: new Date(new Date(over.ts ?? '2026-10-15T10:00:00Z').getTime() + i * 60_000),
  }));
}
