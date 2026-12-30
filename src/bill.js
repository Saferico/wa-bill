// The rules engine. Every decision here is a rule Meta states on its pricing
// page (see README "The pricing model"), applied to one message at a time.

import { resolveMarket, rateMicros } from './rates.js';
import { monthKey, isoDate, toMicros } from './util.js';
import { STATUS_RANK, DELIVERED_STATUSES } from './parse.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const REASONS = {
  charged: 'charged',
  free_tier: 'free_tier',
  fep: 'fep',
  service_pre_oct: 'service_pre_oct',
  utility_csw_pre_oct: 'utility_csw_pre_oct',
  not_delivered: 'not_delivered',
  unpriced: 'unpriced',
  meta_business_agent: 'meta_business_agent',
};

export const REASON_LABEL = {
  charged: 'charged',
  free_tier: 'free: monthly service free tier',
  fep: 'free: free entry point window',
  service_pre_oct: 'free: service was not charged before 1 Oct 2026',
  utility_csw_pre_oct: 'free: utility in a customer window before 1 Oct 2026',
  not_delivered: 'not delivered, so not charged',
  unpriced: 'no rate for this market',
  meta_business_agent: 'Meta Business Agent, priced per token not per message',
};

export function computeBill({ events, index, options = {} }) {
  const tz = options.timezone ?? 'UTC';
  const rules = index.rates.rules ?? {};
  const freeTierLimit = rules.serviceFreeTierPerMonth ?? 1000;
  const serviceChargedFrom = rules.serviceChargedFrom ? new Date(`${rules.serviceChargedFrom}T00:00:00Z`) : null;
  const utilityCswFrom = rules.utilityInCswChargedFrom ? new Date(`${rules.utilityInCswChargedFrom}T00:00:00Z`) : null;
  const fepWindowMs = (rules.fepWindowDays ?? 7) * DAY;
  const cswMs = (rules.cswHours ?? 24) * HOUR;
  const currency = index.rates.meta?.currency ?? 'USD';

  const warnings = [];
  const notes = [];

  // ---- filter and de-duplicate ------------------------------------------
  const inMonth = (date) => {
    if (!options.month) return true;
    if (!date) return true;
    return monthKey(date, tz) === options.month;
  };
  const inScope = (event) => {
    if (!inMonth(event.ts)) return false;
    if (options.business && event.businessPhone !== options.business) return false;
    return true;
  };

  const scoped = events.filter(inScope);
  const outbound = [];
  const inbound = [];
  const aggregates = [];

  const byId = new Map();
  for (const event of scoped) {
    if (event.kind === 'in') { inbound.push(event); continue; }
    if (event.kind === 'agg') { aggregates.push(event); continue; }
    if (event.id) {
      const seen = byId.get(event.id);
      if (!seen) { byId.set(event.id, event); continue; }
      const seenRank = STATUS_RANK[seen.status] ?? -1;
      const nextRank = STATUS_RANK[event.status] ?? -1;
      if (nextRank > seenRank) byId.set(event.id, event);
      else if (nextRank === seenRank && event.category && !seen.category) byId.set(event.id, { ...seen, category: event.category });
      continue;
    }
    outbound.push(event);
  }
  outbound.push(...byId.values());
  outbound.sort((a, b) => (a.ts?.getTime() ?? 0) - (b.ts?.getTime() ?? 0));

  // ---- customer service windows and ad referrals -------------------------
  const pairKey = (bp, user) => `${bp ?? '-'}|${user ?? '-'}`;
  const inboundTimes = new Map();
  const referralTimes = new Map();
  for (const event of inbound) {
    if (!event.ts) continue;
    const key = pairKey(event.businessPhone, event.from);
    if (!inboundTimes.has(key)) inboundTimes.set(key, []);
    inboundTimes.get(key).push(event.ts.getTime());
    if (event.referral) {
      if (!referralTimes.has(key)) referralTimes.set(key, []);
      referralTimes.get(key).push(event.ts.getTime());
    }
  }
  for (const list of inboundTimes.values()) list.sort((a, b) => a - b);

  const windowOpen = (key, ts) => {
    const times = inboundTimes.get(key);
    if (!times || !ts) return null;
    const t = ts.getTime();
    let last = null;
    for (const time of times) { if (time <= t) last = time; else break; }
    return last != null && t - last <= cswMs;
  };
  const referralPending = (key, ts) => {
    const times = referralTimes.get(key);
    if (!times || !ts) return false;
    const t = ts.getTime();
    return times.some((time) => time <= t && t - time <= cswMs);
  };

  const fepUntil = new Map();

  // ---- accumulate --------------------------------------------------------
  const lines = new Map();
  const freeTier = new Map();
  const byTemplate = new Map();
  const totals = {
    delivered: 0, charged: 0, free: 0, inbound: 0,
    notDelivered: 0, unpriced: 0, costMicros: 0, undeliveredUnconfirmed: 0,
    inboundReferrals: 0, uncategorized: 0,
  };
  const freeReasons = new Map();
  const reconciliation = { checked: 0, disagreements: [] };
  const unknownBusiness = new Set();
  let sawUndatedAggregate = false;
  let fallbackTs = null;

  const addLine = (category, market, reason, rateInfo, charged, free, costMicros) => {
    const key = `${category}|${market?.name ?? 'unknown'}|${reason}`;
    if (!lines.has(key)) {
      lines.set(key, {
        category,
        market: market?.name ?? 'unknown',
        marketKey: market?.countries?.[0] ?? null,
        reason,
        rateCategory: rateInfo?.category ?? category,
        rateMicros: rateInfo?.micros ?? null,
        authIntlMicros: market?.authInternational != null ? toMicros(market.authInternational) : null,
        delivered: 0,
        charged: 0,
        free: 0,
        costMicros: 0,
      });
    }
    const line = lines.get(key);
    line.delivered += charged + free;
    line.charged += charged;
    line.free += free;
    line.costMicros += costMicros;
    return line;
  };

  const addFreeReason = (reason, category, count, savedMicros) => {
    const key = `${reason}|${category}`;
    if (!freeReasons.has(key)) freeReasons.set(key, { reason, category, count: 0, savedMicros: 0 });
    const entry = freeReasons.get(key);
    entry.count += count;
    entry.savedMicros += savedMicros;
  };

  const countFreeTier = (bp, ts, month) => {
    const key = `${bp ?? 'unknown'}|${month}`;
    if (!freeTier.has(key)) freeTier.set(key, { businessPhone: bp ?? null, month, used: 0, limit: freeTierLimit, over: 0 });
    return freeTier.get(key);
  };

  const decide = (event) => {
    const category = event.category ?? 'service';
    const bp = event.businessPhone;
    if (!bp) unknownBusiness.add(event.kind);
    const pair = pairKey(bp, event.to ?? event.from);
    const ts = event.ts ?? fallbackTs;
    const tsMs = ts ? ts.getTime() : null;

    if (category === 'meta_business_agent') {
      return { reason: REASONS.meta_business_agent, free: event.count, charged: 0 };
    }

    const market = event.market != null ? resolveMarket(index, event.market) : resolveMarket(index, event.to);
    const rateInfo = market ? rateMicros(market, category, options) : null;

    // The window runs 7 days from the first reply that opens it. Messages
    // inside it do not extend it.
    const isFepFlagged = event.pricingType === 'referral_conversion' || event.subtype === 'fep';
    const openUntil = fepUntil.get(pair) ?? 0;
    const inFep = isFepFlagged || (tsMs != null && openUntil > tsMs);
    if (inFep) {
      if (tsMs != null && !(openUntil > tsMs)) fepUntil.set(pair, tsMs + fepWindowMs);
      return { reason: REASONS.fep, market, rateInfo, free: event.count, charged: 0 };
    }
    // A user who arrived from an ad opens a 7-day window on our first reply.
    if (tsMs != null && referralPending(pair, ts)) {
      fepUntil.set(pair, tsMs + fepWindowMs);
      return { reason: REASONS.fep, market, rateInfo, free: event.count, charged: 0 };
    }

    if (category === 'service' && serviceChargedFrom && ts && ts < serviceChargedFrom) {
      return { reason: REASONS.service_pre_oct, market, rateInfo, free: event.count, charged: 0 };
    }
    if (category === 'utility' && utilityCswFrom && ts && ts < utilityCswFrom) {
      const open = windowOpen(pair, ts);
      if (open) return { reason: REASONS.utility_csw_pre_oct, market, rateInfo, free: event.count, charged: 0 };
    }

    if (category === 'service' && serviceChargedFrom && ts && ts >= serviceChargedFrom) {
      const bucket = countFreeTier(bp, ts, monthKey(ts, tz));
      const room = Math.max(0, bucket.limit - bucket.used);
      const free = Math.min(room, event.count);
      const charged = event.count - free;
      bucket.used += free;
      bucket.over += charged;
      return { reason: charged > 0 ? REASONS.charged : REASONS.free_tier, market, rateInfo, free, charged, tierSplit: true };
    }

    return { reason: REASONS.charged, market, rateInfo, free: 0, charged: event.count };
  };

  const recordTemplate = (category, template, delivered, charged, costMicros, market) => {
    if (category !== 'marketing' && category !== 'utility') return;
    const tkey = `${category}|${template ?? '(no template name)'}`;
    if (!byTemplate.has(tkey)) {
      byTemplate.set(tkey, {
        category,
        template: template ?? '(no template name)',
        delivered: 0, charged: 0, costMicros: 0, utilityCostMicros: 0, markets: new Set(),
      });
    }
    const t = byTemplate.get(tkey);
    t.delivered += delivered;
    t.charged += charged;
    t.costMicros += costMicros;
    if (market) {
      const utilRate = rateMicros(market, 'utility', options);
      t.utilityCostMicros += (utilRate?.micros ?? 0) * charged;
      t.markets.add(market.name);
    }
  };

  const record = (event, outcome) => {
    const category = event.category ?? 'service';
    if (!event.category) totals.uncategorized += event.count;
    const costMicros = outcome.rateInfo ? outcome.rateInfo.micros * outcome.charged : 0;
    if (!outcome.rateInfo && outcome.charged > 0) totals.unpriced += outcome.charged;
    totals.charged += outcome.charged;
    totals.free += outcome.free;
    totals.costMicros += costMicros;

    if (outcome.tierSplit) {
      // Two lines on purpose: the free tier and the messages above it read
      // better apart than as one mixed row.
      if (outcome.free > 0) {
        addLine(category, outcome.market, REASONS.free_tier, outcome.rateInfo, 0, outcome.free, 0);
        addFreeReason(REASONS.free_tier, category, outcome.free, (outcome.rateInfo?.micros ?? 0) * outcome.free);
      }
      if (outcome.charged > 0) {
        addLine(category, outcome.market, REASONS.charged, outcome.rateInfo, outcome.charged, 0, costMicros);
      }
    } else if (outcome.charged > 0) {
      addLine(category, outcome.market, REASONS.charged, outcome.rateInfo, outcome.charged, 0, costMicros);
    } else if (outcome.free > 0) {
      addLine(category, outcome.market, outcome.reason, outcome.rateInfo, 0, outcome.free, 0);
      addFreeReason(outcome.reason, category, outcome.free, (outcome.rateInfo?.micros ?? 0) * outcome.free);
    }

    recordTemplate(category, event.template, event.count, outcome.charged, costMicros, outcome.market);
    return costMicros;
  };

  for (const event of outbound) {
    const delivered = DELIVERED_STATUSES.has(event.status);
    if (!delivered) {
      totals.notDelivered += 1;
      if (event.status === 'sent') totals.undeliveredUnconfirmed += 1;
      continue;
    }
    fallbackTs = event.ts ?? fallbackTs;
    totals.delivered += 1;
    const outcome = decide(event);
    record(event, outcome);

    if (event.billable != null) {
      reconciliation.checked += 1;
      const weCharge = outcome.charged > 0;
      if (event.billable !== weCharge) {
        reconciliation.disagreements.push({
          messageId: event.id,
          metaSaysBillable: event.billable,
          rulesSayCharged: weCharge,
          category: event.category,
          reason: outcome.reason,
        });
      }
    }
  }

  for (const row of aggregates) {
    if (row.direction === 'in') {
      totals.inbound += row.count;
      continue;
    }
    if (!row.ts) sawUndatedAggregate = true;
    totals.delivered += row.count;
    record(row, decide({ ...row, to: row.market, count: row.count }));
  }

  totals.inbound += inbound.length;
  totals.inboundReferrals = inbound.filter((e) => e.referral).length;
  if (sawUndatedAggregate) {
    notes.push('usage export has no per-message timestamps: customer windows and the 7-day ad window cannot be inferred, and the free tier is applied in row order');
  }
  if (unknownBusiness.size) {
    notes.push('no business phone number in the input: the 1,000 service messages were treated as one pool');
  }
  if (totals.undeliveredUnconfirmed) {
    const n = totals.undeliveredUnconfirmed;
    warnings.push(`${n} message${n === 1 ? '' : 's'} only ever reached status "sent". Meta charges on delivery, so ${n === 1 ? 'it is' : 'they are'} not counted. Include delivered statuses for an exact bill.`);
  }
  if (totals.uncategorized) {
    const n = totals.uncategorized;
    warnings.push(`${n} delivered message${n === 1 ? ' carries' : 's carry'} no category, so ${n === 1 ? 'it was' : 'they were'} priced as service. `
      + 'Add the pricing.category (or conversation.origin) field, or the marketing line will read as service.');
  }
  if (totals.unpriced) {
    const n = totals.unpriced;
    warnings.push(`${n} message${n === 1 ? ' has' : 's have'} no rate: the market is not in the rate file and there is no "Other" row. Add one, or ${n === 1 ? 'it stays' : 'they stay'} unpriced.`);
  }
  if (reconciliation.disagreements.length) {
    warnings.push(`${reconciliation.disagreements.length} of ${reconciliation.checked} messages carry a "billable" flag from Meta that disagrees with these rules. Check those before you trust the total.`);
  }

  // ---- roll-ups ---------------------------------------------------------
  const lineList = [...lines.values()].map((line) => ({
    ...line,
    reasonLabel: REASON_LABEL[line.reason] ?? line.reason,
  }));

  const byCategory = new Map();
  const byMarket = new Map();
  for (const line of lineList) {
    if (line.reason === REASONS.not_delivered) continue;
    if (!byCategory.has(line.category)) {
      byCategory.set(line.category, { category: line.category, delivered: 0, charged: 0, free: 0, costMicros: 0 });
    }
    const c = byCategory.get(line.category);
    c.delivered += line.delivered; c.charged += line.charged; c.free += line.free; c.costMicros += line.costMicros;

    if (!byMarket.has(line.market)) {
      byMarket.set(line.market, { market: line.market, marketKey: line.marketKey, delivered: 0, charged: 0, free: 0, costMicros: 0 });
    }
    const m = byMarket.get(line.market);
    m.delivered += line.delivered; m.charged += line.charged; m.free += line.free; m.costMicros += line.costMicros;
  }

  const dates = scoped.map((e) => e.ts).filter(Boolean).sort((a, b) => a - b);
  const period = {
    from: dates.length ? isoDate(dates[0]) : null,
    to: dates.length ? isoDate(dates[dates.length - 1]) : null,
    months: [...new Set(dates.map((d) => monthKey(d, tz)))].sort(),
    monthOnly: scoped.length > 0 && scoped.every((e) => e.monthOnly === true),
    timezone: tz,
  };
  if (options.month) period.months = [options.month];

  const businessPhones = [...new Set(scoped.map((e) => e.businessPhone).filter(Boolean))].sort();

  return {
    currency,
    period,
    businessPhones,
    totals,
    lines: lineList,
    byCategory: [...byCategory.values()].sort((a, b) => b.costMicros - a.costMicros),
    byMarket: [...byMarket.values()].sort((a, b) => b.costMicros - a.costMicros),
    byTemplate: [...byTemplate.values()].map((t) => ({ ...t, markets: [...t.markets] })).sort((a, b) => b.costMicros - a.costMicros),
    freeTier: [...freeTier.values()].sort((a, b) => a.month.localeCompare(b.month)),
    freeReasons: [...freeReasons.values()].sort((a, b) => b.savedMicros - a.savedMicros),
    reconciliation,
    warnings,
    notes,
    rates: {
      path: index.rates.path ?? null,
      effectiveFrom: index.rates.meta?.effectiveFrom ?? null,
      rateCard: index.rates.meta?.rateCard ?? null,
      source: index.rates.meta?.source ?? null,
      nextCard: index.rates.meta?.nextCard ?? null,
      freeTierLimit,
      fepWindowDays: rules.fepWindowDays ?? 7,
    },
  };
}
