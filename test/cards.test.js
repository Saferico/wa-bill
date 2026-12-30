// Rate cards by date. Meta moves prices on the 1st of a quarter, and a bill
// that straddles one has to be priced on the card in effect that day.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billOf, agg } from './helpers.js';
import { loadRates, buildRateBook, cardForMonth } from '../src/rates.js';

const rates = loadRates();
const book = buildRateBook(rates);

test('the book carries the October 2026 card and the January 2027 card', () => {
  assert.deepEqual(book.cards.map((c) => c.effectiveFrom), ['2026-10-01', '2027-01-01']);
  assert.match(book.cards[1].rateCard, /1 January 2027/);
  assert.match(book.cards[1].source, /developers\.facebook\.com/);
  assert.equal(book.cards[1].verifiedAt, '2026-12-30');
});

test('India marketing is 0.0118 until 31 December 2026 and 0.009 after', () => {
  const december = billOf([agg('IN', 'marketing', 1000, '2026-12')]);
  const january = billOf([agg('IN', 'marketing', 1000, '2027-01')]);
  assert.equal(december.totals.costMicros, 1000 * 11800);
  assert.equal(january.totals.costMicros, 1000 * 9000);
});

test('Indonesia and Colombia change on the same date', () => {
  assert.equal(billOf([agg('ID', 'marketing', 1000, '2026-12')]).totals.costMicros, 1000 * 41100);
  assert.equal(billOf([agg('ID', 'marketing', 1000, '2027-01')]).totals.costMicros, 1000 * 32700);
  assert.equal(billOf([agg('CO', 'utility', 1000, '2026-12')]).totals.costMicros, 1000 * 800);
  assert.equal(billOf([agg('CO', 'utility', 1000, '2027-01')]).totals.costMicros, 1000 * 2000);
});

test('markets Meta did not change keep their rate in 2027', () => {
  const december = billOf([agg('EG', 'marketing', 1000, '2026-12')]);
  const january = billOf([agg('EG', 'marketing', 1000, '2027-01')]);
  assert.equal(december.totals.costMicros, january.totals.costMicros);
});

test('a bill that straddles the new year is priced on both cards', () => {
  const bill = billOf([
    agg('IN', 'marketing', 1000, '2026-12'),
    agg('IN', 'marketing', 1000, '2027-01'),
  ]);
  assert.equal(bill.totals.costMicros, 1000 * 11800 + 1000 * 9000);
  assert.deepEqual(bill.rates.cardsUsed, ['2026-10-01', '2027-01-01']);
  assert.match(bill.notes.join(' '), /spans 2 rate cards/);
});

test('a single month reports the one card it used', () => {
  const bill = billOf([agg('EG', 'marketing', 1000, '2026-10')]);
  assert.deepEqual(bill.rates.cardsUsed, ['2026-10-01']);
  assert.equal(bill.rates.effectiveFrom, '2026-10-01');
  assert.equal(bill.notes.join(' ').includes('spans'), false);
});

test('the card lookup falls back to the first card before its date', () => {
  assert.equal(cardForMonth(book, '2020-01').effectiveFrom, '2026-10-01');
  assert.equal(cardForMonth(book, '2027-06').effectiveFrom, '2027-01-01');
  assert.equal(cardForMonth(book, null).effectiveFrom, '2027-01-01');
});

test('the 2027 card only overrides the markets it lists', () => {
  const card = book.cards[1];
  assert.equal(card.markets.Egypt.rates.marketing, rates.markets.Egypt.rates.marketing);
  assert.equal(card.markets.India.rates.marketing, 0.009);
  assert.equal(card.markets.India.authInternational, 0.026);
});
