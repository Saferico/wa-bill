// Rate table loading and market resolution.
//
// The rate file is plain JSON on purpose: when Meta publishes a new card you
// edit data/rates.json, not this code. Market is decided by the recipient's
// country calling code, exactly as Meta does it.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMicros, normalizePhone } from './util.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_RATES_PATH = resolve(HERE, '..', 'data', 'rates.json');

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
  if (!data.markets || typeof data.markets !== 'object') {
    throw new Error(`rate file ${path} has no "markets" object`);
  }
  for (const [name, market] of Object.entries(data.markets)) {
    if (!market.rates) throw new Error(`market "${name}" has no rates`);
    for (const category of data.categories ?? ['marketing', 'utility', 'authentication', 'service']) {
      if (category === 'service' && market.rates.service == null) continue;
      if (market.rates[category] == null) {
        throw new Error(`market "${name}" has no rate for category "${category}"`);
      }
    }
  }
  return { ...data, path };
}

export function buildRateIndex(rates) {
  const byName = new Map();
  const byCallingCode = new Map();
  const byCountry = new Map();

  for (const [name, market] of Object.entries(rates.markets)) {
    const entry = {
      name,
      countries: market.countries ?? [],
      callingCodes: market.callingCodes ?? [],
      rates: market.rates,
      authInternational: market.authInternational ?? null,
    };
    byName.set(name.toLowerCase(), entry);
    for (const code of entry.callingCodes) {
      // Longest prefix wins, so +1809 (Dominican Republic) beats +1 (North America).
      if (!byCallingCode.has(code)) byCallingCode.set(code, entry);
    }
    for (const iso of entry.countries) byCountry.set(iso.toUpperCase(), entry);
  }

  return { rates, byName, byCallingCode, byCountry, other: byName.get('other') ?? null };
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
