// The rate file is data, and these tests keep it honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRates, buildRateIndex, resolveMarket } from '../src/rates.js';

const rates = loadRates();
const index = buildRateIndex(rates);
const CATEGORIES = ['marketing', 'utility', 'authentication', 'service'];

test('the three launch markets are present with all four categories', () => {
  for (const market of ['Egypt', 'Saudi Arabia', 'United Arab Emirates']) {
    assert.ok(rates.markets[market], `${market} is missing`);
    for (const category of CATEGORIES) {
      assert.equal(typeof rates.markets[market].rates[category], 'number', `${market}.${category}`);
    }
  }
});

test('Egypt matches the published USD card of 1 October 2026', () => {
  assert.deepEqual(rates.markets.Egypt.rates, {
    marketing: 0.0644, utility: 0.0036, authentication: 0.0036, service: 0.0036,
  });
  assert.equal(rates.markets.Egypt.authInternational, 0.065);
});

test('Saudi Arabia and the UAE match the published card', () => {
  assert.deepEqual(rates.markets['Saudi Arabia'].rates, {
    marketing: 0.0576, utility: 0.0107, authentication: 0.0107, service: 0.0107,
  });
  assert.deepEqual(rates.markets['United Arab Emirates'].rates, {
    marketing: 0.0576, utility: 0.0157, authentication: 0.0157, service: 0.0157,
  });
});

test('every market has all four categories and a rate above zero', () => {
  for (const [name, market] of Object.entries(rates.markets)) {
    for (const category of CATEGORIES) {
      assert.ok(market.rates[category] > 0, `${name}.${category} must be positive`);
    }
  }
});

test('the card carries its source and effective date', () => {
  assert.equal(rates.meta.effectiveFrom, '2026-10-01');
  assert.match(rates.meta.source, /developers\.facebook\.com\/docs\/whatsapp\/pricing/);
  assert.match(rates.meta.note, /check/i);
});

test('there is a fallback for markets Meta does not name', () => {
  assert.ok(rates.markets.Other, 'Other row missing');
  assert.equal(resolveMarket(index, '9991234567').name, 'Other');
});

test('no country calling code is claimed by two markets', () => {
  const seen = new Map();
  for (const [name, market] of Object.entries(rates.markets)) {
    for (const code of market.callingCodes ?? []) {
      assert.equal(seen.has(code), false, `+${code} is in both ${seen.get(code)} and ${name}`);
      seen.set(code, name);
    }
  }
});

test('Egypt, Saudi Arabia and the UAE resolve from their calling codes', () => {
  assert.equal(resolveMarket(index, '201000000000').name, 'Egypt');
  assert.equal(resolveMarket(index, '966500000000').name, 'Saudi Arabia');
  assert.equal(resolveMarket(index, '971500000000').name, 'United Arab Emirates');
});
