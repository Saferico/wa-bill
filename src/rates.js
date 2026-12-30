// Rate table loading, market resolution and volume tiers.
//
// The rate file is plain JSON on purpose: when Meta publishes a new card you
// edit data/rates.json, not this code. It holds the current card in `markets`
// and any later cards in `cards`, each listing only the markets whose rates
// change. Market is decided by the recipient's country calling code, exactly
// as Meta does it.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMicros, normalizePhone, monthKey } from './util.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_RATES_PATH = resolve(HERE, '..', 'data', 'rates.json');

const CATEGORY_KEYS = ['marketing', 'utility', 'authentication', 'service'];

function validateMarkets(markets, where, categories) {
  if (!markets || typeof markets !== 'object') throw new Error(`${where} has no "markets" object`);
  for (const [name, market] of Object.entries(markets)) {
    if (!market.rates) throw new Error(`${where}: market "${name}" has no rates`);
    for (const category of categories) {
      if (category === 'service' && market.rates.service == null) continue;
      if (market.rates[category] == null) {
        throw new Error(`${where}: market "${name}" has no rate for category "${category}"`);
      }
    }
  }
}

export function loadRates(path = DEFAULT_RATES_PATH) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`cannot read rate file ${path}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`rate file ${path} is not valid JSON: ${err.message}`);
  }
  const categories = data.categories ?? CATEGORY_KEYS;
  validateMarkets(data.markets, `rate file ${path}`, categories);
  for (const [i, card] of (data.cards ?? []).entries()) {
    const where = `rate file ${path}, card ${i + 1} (${card.effectiveFrom ?? 'no date'})`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(card.effectiveFrom ?? '')) {
      throw new Error(`${where}: effectiveFrom must be YYYY-MM-DD`);
    }
    validateMarkets(card.markets, where, categories);
  }
  return { ...data, path };
}

function marketEntry(name, market) {
  return {
    name,
    countries: market.countries ?? [],
    callingCodes: market.callingCodes ?? [],
    rates: market.rates,
    authInternational: market.authInternational ?? null,
    tiers: market.tiers ?? null,
  };
}

export function buildRateIndexFromMarkets(markets, extra = {}) {
  const byName = new Map();
  const byCallingCode = new Map();
  const byCountry = new Map();

  for (const [name, market] of Object.entries(markets)) {
    const entry = marketEntry(name, market);
    byName.set(name.toLowerCase(), entry);
    for (const code of entry.callingCodes) {
      // Longest prefix wins, so +1809 (Dominican Republic) beats +1 (North America).
      if (!byCallingCode.has(code)) byCallingCode.set(code, entry);
    }
    for (const iso of entry.countries) byCountry.set(iso.toUpperCase(), entry);
  }

  return { rates: { ...extra, markets }, byName, byCallingCode, byCountry, other: byName.get('other') ?? null };
}

export function buildRateIndex(rates) {
  return buildRateIndexFromMarkets(rates.markets, rates);
}

// A rate book is the current card plus every later card, each a full snapshot
// of the markets in effect from its date. A bill is priced on the card that
// was in effect for each message.
export function buildRateBook(rates) {
  const base = {
    effectiveFrom: rates.meta?.effectiveFrom ?? '1970-01-01',
    rateCard: rates.meta?.rateCard ?? 'rate file',
    source: rates.meta?.source ?? null,
    verifiedAt: rates.meta?.verifiedAt ?? null,
    note: null,
    markets: rates.markets,
  };
  const cardMeta = (card) => ({
    rules: rates.rules ?? {},
    categories: rates.categories ?? CATEGORY_KEYS,
    meta: {
      currency: rates.meta?.currency ?? 'USD',
      effectiveFrom: card.effectiveFrom,
      rateCard: card.rateCard,
      source: card.source,
      verifiedAt: card.verifiedAt,
    },
  });
  const cards = [{ ...base, markets: structuredClone(base.markets), index: buildRateIndexFromMarkets(base.markets, cardMeta(base)) }];

  const later = [...(rates.cards ?? [])].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (const card of later) {
    const previous = cards[cards.length - 1];
    const markets = structuredClone(previous.markets);
    for (const [name, override] of Object.entries(card.markets)) {
      const existing = markets[name];
      if (!existing) throw new Error(`card ${card.effectiveFrom} overrides unknown market "${name}"`);
      markets[name] = { ...existing, ...override, rates: { ...existing.rates, ...(override.rates ?? {}) } };
    }
    const snapshot = {
      effectiveFrom: card.effectiveFrom,
      rateCard: card.rateCard ?? `rates from ${card.effectiveFrom}`,
      source: card.source ?? previous.source,
      verifiedAt: card.verifiedAt ?? previous.verifiedAt,
      note: card.note ?? null,
      markets,
    };
    cards.push({ ...snapshot, index: buildRateIndexFromMarkets(markets, cardMeta(snapshot)) });
  }

  return {
    cards,
    rules: rates.rules ?? {},
    currency: rates.meta?.currency ?? 'USD',
    categories: rates.categories ?? CATEGORY_KEYS,
    path: rates.path ?? null,
  };
}

// Cards take effect at 12am on their date in the Messaging account's timezone,
// and Meta only ever moves them on the 1st of a quarter, so a month key picks
// the card exactly.
export function cardForMonth(book, month) {
  if (!month) return book.cards[book.cards.length - 1];
  let chosen = book.cards[0];
  for (const card of book.cards) {
    if (card.effectiveFrom.slice(0, 7) <= month) chosen = card;
  }
  return chosen;
}

export function cardForDate(book, date, timeZone = 'UTC') {
  return date ? cardForMonth(book, monthKey(date, timeZone)) : null;
}

// Wrap a single rate index as a one-card book, so callers that hold an index
// (and every existing test) keep working.
export function bookFromIndex(index) {
  const meta = index.rates.meta ?? {};
  return {
    cards: [{
      effectiveFrom: meta.effectiveFrom ?? '1970-01-01',
      rateCard: meta.rateCard ?? 'rate file',
      source: meta.source ?? null,
      verifiedAt: meta.verifiedAt ?? null,
      note: null,
      markets: index.rates.markets,
      index,
    }],
    rules: index.rates.rules ?? {},
    currency: meta.currency ?? 'USD',
    categories: index.rates.categories ?? CATEGORY_KEYS,
    path: index.rates.path ?? null,
  };
}

export function resolveMarket(index, phoneOrRef) {
  if (phoneOrRef == null) return null;
  const ref = String(phoneOrRef).trim();
  if (!ref) return null;

  // An ISO code ("EG") or a market name ("Egypt") from an aggregate export.
  if (!/^\+?[\d\s()-]+$/.test(ref)) {
    const upper = ref.toUpperCase();
    if (index.byCountry.has(upper)) return { ...index.byCountry.get(upper), countryIso: upper, via: 'iso' };
    const byName = index.byName.get(ref.toLowerCase());
    if (byName) return { ...byName, countryIso: byName.countries[0] ?? null, via: 'name' };
    return null;
  }

  const digits = normalizePhone(ref);
  if (!digits) return null;
  for (let len = Math.min(4, digits.length); len >= 1; len -= 1) {
    const hit = index.byCallingCode.get(digits.slice(0, len));
    if (hit) return { ...hit, callingCode: digits.slice(0, len), via: 'calling-code' };
  }
  if (index.other) return { ...index.other, via: 'other' };
  return null;
}

// Returns the rate in micro-dollars, or null when the market has no rate.
// Meta charges authentication-international rates when the business is not
// located in the recipient's market, with one exception: the business's own
// market keeps the normal authentication rate.
export function rateMicros(market, category, options = {}) {
  if (!market) return null;
  const home = options.homeMarket ? String(options.homeMarket).toUpperCase() : null;
  const foreign = home ? !(market.countries ?? []).includes(home) : false;
  const useAuthIntl = category === 'authentication'
    && market.authInternational != null
    && (options.authIntl === true || foreign);
  const rate = useAuthIntl ? market.authInternational : market.rates[category];
  if (rate == null) return null;
  return { micros: toMicros(rate), category: useAuthIntl ? 'authentication-international' : category };
}

// The tier ladder for one market-category pair, or null when Meta publishes
// none (marketing and service never have tiers).
export function tierLadder(market, rateCategory) {
  const tiers = market?.tiers;
  if (!tiers) return null;
  if (rateCategory === 'authentication-international') return tiers.authenticationInternational ?? null;
  if (rateCategory === 'authentication') return tiers.authentication ?? null;
  if (rateCategory === 'utility') return tiers.utility ?? null;
  return null;
}

// Prices `count` messages starting after `alreadyCharged` in the month, walking
// the tiers in order. Returns the slices so a ledger can show each tier.
export function priceWithTiers(market, rateCategory, count, alreadyCharged) {
  const ladder = tierLadder(market, rateCategory);
  if (!ladder || !ladder.length) return null;
  const slices = [];
  let position = alreadyCharged;
  let remaining = count;
  let previousUpTo = 0;
  for (const [index, tier] of ladder.entries()) {
    const upper = tier.upTo == null ? Infinity : tier.upTo;
    const room = Math.max(0, upper - Math.max(position, previousUpTo));
    if (remaining > 0 && room > 0) {
      const take = Math.min(room, remaining);
      slices.push({ tier: index, count: take, rateMicros: toMicros(tier.rate), discountPct: tier.discountPct ?? 0, upTo: tier.upTo ?? null });
      remaining -= take;
      position += take;
    }
    previousUpTo = upper;
    if (remaining <= 0) break;
  }
  return slices;
}
