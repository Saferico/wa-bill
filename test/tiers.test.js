// Volume tiers: Meta's per market-category ladder for utility and
// authentication. The rate in each tier applies only to the messages inside
// that tier, the count resets monthly, and it accrues across the portfolio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billOf, agg, out, inbound, series, BOOK } from './helpers.js';
import { loadRates, buildRateBook, priceWithTiers, buildRateIndex, resolveMarket } from '../src/rates.js';
import { computeBill } from '../src/bill.js';

const rates = loadRates();
const index = buildRateIndex(rates);

test('Egypt utility prices 100,000 at list and the next 50,000 at the 5% tier', () => {
  const bill = billOf([agg('EG', 'utility', 150000)]);
  assert.equal(bill.totals.costMicros, 100000 * 3600 + 50000 * 3400);
  const tiers = bill.lines.filter((l) => l.category === 'utility').map((l) => [l.tier, l.charged, l.rateMicros]);
  assert.deepEqual(tiers, [[0, 100000, 3600], [1, 50000, 3400]]);
});

test('the tier discount is reported as money saved against list rates', () => {
  const bill = billOf([agg('EG', 'utility', 150000)]);
  assert.equal(bill.volumeTiers.length, 1);
  const [row] = bill.volumeTiers;
  assert.equal(row.charged, 150000);
  assert.equal(row.listCostMicros, 150000 * 3600);
  assert.equal(row.costMicros, 100000 * 3600 + 50000 * 3400);
  assert.equal(row.savedMicros, 50000 * 200);
  assert.equal(row.discountPct, 5);
  assert.equal(row.nextUpTo, 4500000, 'the next discount is the 10% tier, not the one already reached');
  assert.equal(row.messagesToNextTier, 4500000 - 150000 + 1);
});

test('the ladder starts again every month', () => {
  const october = billOf([agg('EG', 'utility', 150000, '2026-10')]);
  const both = billOf([agg('EG', 'utility', 150000, '2026-10'), agg('EG', 'utility', 150000, '2026-11')]);
  assert.equal(both.totals.costMicros, october.totals.costMicros * 2);
  assert.deepEqual(both.volumeTiers.map((r) => r.month), ['2026-10', '2026-11']);
});

test('tiers accrue across every business number in the portfolio', () => {
  const one = billOf([agg('EG', 'utility', 120000, '2026-10', { businessPhone: '201000000001' })]);
  const two = billOf([
    agg('EG', 'utility', 60000, '2026-10', { businessPhone: '201000000001' }),
    agg('EG', 'utility', 60000, '2026-10', { businessPhone: '201000000002' }),
  ]);
  assert.equal(two.totals.costMicros, one.totals.costMicros, 'the portfolio count is what decides the tier');
  assert.equal(one.totals.costMicros, 100000 * 3600 + 20000 * 3400);
});

test('marketing and service have no tiers', () => {
  const bill = billOf([agg('EG', 'marketing', 500000), agg('EG', 'service', 500000)]);
  assert.equal(bill.volumeTiers.length, 0);
  const marketing = bill.lines.find((l) => l.category === 'marketing');
  assert.equal(marketing.rateMicros, 64400);
  assert.equal(marketing.tier, null);
});

test('free messages do not count toward the tier', () => {
  const events = [
    inbound({ ts: '2026-10-01T09:00:00Z', referral: true, referralSource: 'ad' }),
    out({ ts: '2026-10-01T10:00:00Z', category: 'utility', count: 5000 }),
    agg('EG', 'utility', 150000, '2026-10'),
  ];
  const bill = billOf(events);
  const charged = bill.lines.filter((l) => l.category === 'utility' && l.reason === 'charged');
  assert.equal(charged.reduce((a, l) => a + l.charged, 0), 150000);
  assert.equal(charged.find((l) => l.tier === 1).charged, 50000, 'the free 5,000 did not push the tier');
});

test('authentication-international has its own ladder', () => {
  // 400,000 authentication messages to Saudi numbers from an Egyptian
  // business: 300,000 at 0.0598, the rest at the 5% tier 0.0568.
  const bill = billOf([agg('SA', 'authentication', 400000)], { homeMarket: 'EG' });
  assert.equal(bill.totals.costMicros, 300000 * 59800 + 100000 * 56800);
  const rows = bill.lines.filter((l) => l.category === 'authentication');
  assert.equal(rows[0].rateCategory, 'authentication-international');
});

test('--no-tiers prices the same volume at list rates', () => {
  const withTiers = billOf([agg('EG', 'utility', 150000)]);
  const without = billOf([agg('EG', 'utility', 150000)], { tiers: false });
  assert.equal(without.totals.costMicros, 150000 * 3600);
  assert.equal(without.volumeTiers.length, 0);
  assert.equal(without.rates.tiersEnabled, false);
  assert.ok(without.totals.costMicros > withTiers.totals.costMicros);
});

test('a card without tier rates is priced at list and says so', () => {
  const bill = billOf([agg('IN', 'utility', 150000, '2027-01')]);
  assert.equal(bill.totals.costMicros, 150000 * 1200);
  assert.match(bill.warnings.join(' '), /No volume-tier rates for India/);
});

test('priceWithTiers walks the ladder from where the month already is', () => {
  const market = resolveMarket(index, '201000000000');
  assert.deepEqual(priceWithTiers(market, 'utility', 1000, 99999).map((s) => [s.count, s.rateMicros]),
    [[1, 3600], [999, 3400]]);
  assert.deepEqual(priceWithTiers(market, 'marketing', 1000, 0), null);
});

test('every market has a usable ladder: starts at list, ascending, open-ended', () => {
  for (const [name, market] of Object.entries(rates.markets)) {
    for (const category of ['utility', 'authentication']) {
      const ladder = market.tiers?.[category];
      assert.ok(Array.isArray(ladder) && ladder.length > 1, `${name}.${category} has no ladder`);
      assert.equal(ladder[0].rate, market.rates[category], `${name}.${category} tier 0 must be the list rate`);
      assert.equal(ladder[0].upTo > 0, true);
      assert.equal(ladder[ladder.length - 1].upTo, null, `${name}.${category} must end open-ended`);
      for (let i = 1; i < ladder.length; i += 1) {
        assert.ok(ladder[i].upTo === null || ladder[i].upTo > ladder[i - 1].upTo, `${name}.${category} bounds must ascend`);
        assert.ok(ladder[i].rate <= ladder[i - 1].rate, `${name}.${category} rates must not rise`);
      }
    }
    if (market.authInternational != null) {
      const intl = market.tiers.authenticationInternational;
      assert.ok(intl, `${name} has an international rate but no ladder`);
      assert.equal(intl[0].rate, market.authInternational);
    }
  }
});

test('a webhook log prices the same tiers as the rolled-up export', () => {
  // A ladder with a boundary small enough to reach in a unit test.
  const rates = loadRates();
  rates.markets.Egypt.tiers.utility = [
    { upTo: 10, rate: 0.0036, discountPct: 0 },
    { upTo: null, rate: 0.0034, discountPct: 5 },
  ];
  const book = buildRateBook(rates);
  const options = { timezone: 'UTC' };
  const fromLog = computeBill({ events: series(25, { category: 'utility' }), book, options });
  const rolled = computeBill({ events: [agg('EG', 'utility', 25)], book, options });
  assert.equal(fromLog.totals.costMicros, rolled.totals.costMicros);
  assert.equal(fromLog.totals.costMicros, 10 * 3600 + 15 * 3400);
});
