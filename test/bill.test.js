// The hand-computed bill: fixture in, exact numbers out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseInput } from '../src/parse.js';
import { loadRates, buildRateIndex } from '../src/rates.js';
import { computeBill } from '../src/bill.js';
import { buildAdvice } from '../src/advice.js';

const fixture = fileURLToPath(new URL('./fixtures/october.ndjson', import.meta.url));
const expected = JSON.parse(readFileSync(new URL('./fixtures/october.expected.json', import.meta.url), 'utf8'));

function billFor(options = {}) {
  const text = readFileSync(fixture, 'utf8');
  const { events, format } = parseInput(text);
  const index = buildRateIndex(loadRates());
  const bill = computeBill({ events, index, options: { timezone: 'UTC', ...options } });
  return { bill, format, events };
}

test('fixture parses as webhook payloads', () => {
  const { format, events } = billFor();
  assert.equal(format, 'webhooks');
  assert.equal(events.length, 1122);
});

test('totals match the hand-computed bill', () => {
  const { bill } = billFor();
  for (const [key, value] of Object.entries(expected.totals)) {
    assert.equal(bill.totals[key], value, `totals.${key}`);
  }
  assert.equal(bill.totals.costMicros, 1948400, '$1.9484 exactly');
});

test('every line matches the hand-computed ledger', () => {
  const { bill } = billFor();
  const actual = new Map(bill.lines.map((l) => [`${l.category}|${l.market}|${l.reason}`, l]));
  for (const [key, want] of Object.entries(expected.lines)) {
    const line = actual.get(key);
    assert.ok(line, `missing line ${key}`);
    assert.equal(line.delivered, want.delivered, `${key} delivered`);
    assert.equal(line.charged, want.charged, `${key} charged`);
    assert.equal(line.free, want.free, `${key} free`);
    assert.equal(line.costMicros, want.costMicros, `${key} cost`);
  }
  assert.equal(actual.size, Object.keys(expected.lines).length, 'no extra lines');
});

test('category and market roll-ups match', () => {
  const { bill } = billFor();
  const cats = new Map(bill.byCategory.map((c) => [c.category, c]));
  for (const [category, want] of Object.entries(expected.byCategory)) {
    const row = cats.get(category);
    assert.ok(row, `missing category ${category}`);
    for (const field of ['delivered', 'charged', 'free', 'costMicros']) {
      assert.equal(row[field], want[field], `${category}.${field}`);
    }
  }
  const markets = new Map(bill.byMarket.map((m) => [m.market, m]));
  for (const [market, want] of Object.entries(expected.byMarket)) {
    const row = markets.get(market);
    assert.ok(row, `missing market ${market}`);
    for (const field of ['delivered', 'charged', 'free', 'costMicros']) {
      assert.equal(row[field], want[field], `${market}.${field}`);
    }
  }
});

test('the free service tier is used up exactly once, and does not roll over', () => {
  const { bill } = billFor();
  const tier = bill.freeTier.find((t) => t.month === '2026-10');
  const want = expected.freeTier[0];
  assert.equal(tier.used, want.used);
  assert.equal(tier.limit, want.limit);
  assert.equal(tier.over, want.over);
  assert.equal(bill.freeTier.length, 1);
});

test('the same message arriving as sent, delivered and read is counted once', () => {
  const { bill, events } = billFor();
  const repeated = events.filter((e) => e.id === 'wamid.FIXTURE000012');
  assert.ok(repeated.length >= 2, 'fixture keeps the repeated statuses');
  const marketingEgypt = bill.lines.find((l) => l.category === 'marketing' && l.market === 'Egypt' && l.reason === 'charged');
  // 10 promo sends + 1 send after the ad window closed, not 12
  assert.equal(marketingEgypt.charged, 11);
});

test('failed and never-delivered messages cost nothing', () => {
  const { bill } = billFor();
  assert.equal(bill.totals.notDelivered, 2);
  assert.equal(bill.totals.undeliveredUnconfirmed, 1);
  assert.ok(bill.warnings.some((w) => /only ever reached status "sent"/.test(w)));
});

test('inbound messages are never charged', () => {
  const { bill } = billFor();
  assert.equal(bill.totals.inbound, 13);
  assert.equal(bill.totals.inboundReferrals, 1);
  const inboundInLedger = bill.lines.filter((l) => l.reason === 'inbound');
  assert.equal(inboundInLedger.length, 0);
});

test('Meta billable flags and our rules agree on the whole fixture', () => {
  const { bill } = billFor();
  assert.equal(bill.reconciliation.checked, 1105);
  assert.deepEqual(bill.reconciliation.disagreements, []);
});

test('advice names the cheap fix and prices it', () => {
  const { bill } = billFor();
  const advice = buildAdvice(bill);
  const fep = advice.findings.find((f) => f.id === 'fep-used');
  assert.ok(fep, 'ad window finding present');
  assert.equal(fep.title, '6 messages rode a free entry point window');
  assert.equal(fep.detail.includes('$0.20'), true);
  const tier = advice.findings.find((f) => f.id.startsWith('free-tier:'));
  assert.match(tier.title, /10 over the free tier/);
  assert.equal(tier.savingMicros, 36000);
  assert.equal(advice.projection.nextMonthCostMicros, 1948400);
});

test('--month keeps only that month', () => {
  const { bill } = billFor({ month: '2026-11' });
  assert.equal(bill.totals.delivered, 0);
  assert.equal(bill.totals.costMicros, 0);
});
