// The rules Meta added after the October 2026 card: the government and
// non-profit policy, the shorter window behind a Facebook Page button, and the
// pricing types the webhook can carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billOf, out, inbound, agg, series } from './helpers.js';

test('a service message marked paid_exempt is free beyond the free tier', () => {
  const events = [
    ...series(1500, { ts: '2026-10-15T10:00:00Z', subtype: 'paid_exempt' }),
  ];
  const bill = billOf(events);
  assert.equal(bill.totals.free, 1500);
  assert.equal(bill.totals.charged, 0);
  assert.equal(bill.totals.costMicros, 0);
  assert.ok(bill.lines.some((l) => l.reason === 'paid_exempt'));
});

test('the policy has an end date, and after it the tier applies again', () => {
  const events = series(1500, { ts: '2028-01-15T10:00:00Z', subtype: 'paid_exempt' });
  const bill = billOf(events);
  assert.equal(bill.totals.free, 1000);
  assert.equal(bill.totals.charged, 500);
});

test('an ordinary service message still uses the free tier first', () => {
  const bill = billOf([out({ subtype: 'free_tier' }), out({})]);
  assert.equal(bill.totals.free, 2);
  assert.equal(bill.totals.charged, 0);
});

test('a referral from a Page button opens 72 hours, not 7 days', () => {
  const events = [
    inbound({ ts: '2026-10-01T09:00:00Z', referral: true, referralSource: 'post' }),
    out({ ts: '2026-10-01T10:00:00Z', category: 'marketing' }), // opens the window
    out({ ts: '2026-10-03T10:00:00Z', category: 'marketing' }), // 48h: free
    out({ ts: '2026-10-04T12:00:00Z', category: 'marketing' }), // 73h: charged
  ];
  const bill = billOf(events);
  assert.equal(bill.totals.free, 2);
  assert.equal(bill.totals.charged, 1);
  assert.match(bill.notes.join(' '), /72 hours/);
});

test('a referral from an ad keeps the 7-day window', () => {
  const events = [
    inbound({ ts: '2026-10-01T09:00:00Z', referral: true, referralSource: 'ad' }),
    out({ ts: '2026-10-01T10:00:00Z', category: 'marketing' }),
    out({ ts: '2026-10-04T12:00:00Z', category: 'marketing' }),
    out({ ts: '2026-10-07T09:00:00Z', category: 'marketing' }),
    out({ ts: '2026-10-09T09:00:00Z', category: 'marketing' }),
  ];
  const bill = billOf(events);
  assert.equal(bill.totals.free, 3, 'everything inside 7 days is free');
  assert.equal(bill.totals.charged, 1);
});

test('a pricing type of free_entry_point is free even without a referral', () => {
  const bill = billOf([out({ pricingType: 'free_entry_point', category: 'marketing' })]);
  assert.equal(bill.totals.charged, 0);
  assert.ok(bill.lines.some((l) => l.reason === 'fep'));
});

test('the free tier still counts a service message inside an ad window as free, not as usage', () => {
  const events = [
    inbound({ ts: '2026-10-01T09:00:00Z', referral: true, referralSource: 'ad' }),
    out({ ts: '2026-10-01T10:00:00Z', category: 'service' }),
    out({ ts: '2026-10-02T10:00:00Z', category: 'service' }),
  ];
  const bill = billOf(events);
  assert.equal(bill.freeTier.length, 0, 'a window message never touches the free tier');
  assert.equal(bill.totals.free, 2);
});

test('a rolled-up export cannot open a window it has no time for', () => {
  const bill = billOf([agg('EG', 'marketing', 100, '2026-10'), inbound({ ts: '2026-10-20T09:00:00Z', referral: true, referralSource: 'ad' })]);
  assert.equal(bill.totals.charged, 100);
  assert.equal(bill.lines.some((l) => l.reason === 'fep'), false);
});

test('--fep-days prices the shorter window Meta\'s business site describes', () => {
  const events = [
    inbound({ ts: '2026-10-01T09:00:00Z', referral: true, referralSource: 'ad' }),
    out({ ts: '2026-10-01T10:00:00Z', category: 'marketing' }),
    out({ ts: '2026-10-04T12:00:00Z', category: 'marketing' }),
  ];
  const seven = billOf(events);
  const three = billOf(events, { fepDays: 3 });
  assert.equal(seven.totals.charged, 0);
  assert.equal(three.totals.charged, 1);
  assert.match(seven.notes.join(' '), /--fep-days 3/);
  assert.equal(three.notes.join(' ').includes('--fep-days 3'), false, 'no note once you have chosen');
});
