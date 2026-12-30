// The rules engine. Every decision here is a rule Meta states on its pricing
// page (see README "The pricing model"), applied to one message at a time, on
// the rate card that was in effect for that message.

import { resolveMarket, rateMicros, bookFromIndex, cardForDate, cardForMonth, priceWithTiers, tierLadder } from './rates.js';
import { monthKey, isoDate, toMicros } from './util.js';
import { STATUS_RANK, DELIVERED_STATUSES } from './parse.js';

const DAY = 86_400_000;

// Meta publishes volume tiers for utility and authentication only, and the
// authentication-international rate has its own ladder.
const TIERED_CATEGORIES = new Set(['utility', 'authentication', 'authentication-international']);
const HOUR = 3_600_000;

export const REASONS = {
  charged: 'charged',
  free_tier: 'free_tier',
  fep: 'fep',
  paid_exempt: 'paid_exempt',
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
  paid_exempt: 'free: eligible government or non-profit policy',
  service_pre_oct: 'free: service was not charged before 1 Oct 2026',
  utility_csw_pre_oct: 'free: utility in a customer window before 1 Oct 2026',
  not_delivered: 'not delivered, so not charged',
  unpriced: 'no rate for this market',
  meta_business_agent: 'Meta Business Agent, priced per token not per message',
};

export function computeBill({ events, index, book, options = {} }) {
  const rateBook = book ?? bookFromIndex(index);
  const tz = options.timezone ?? 'UTC';
  const rules = rateBook.rules ?? {};
  const freeTierLimit = rules.serviceFreeTierPerMonth ?? 1000;
  const serviceChargedFrom = rules.serviceChargedFrom ? new Date(`${rules.serviceChargedFrom}T00:00:00Z`) : null;
  const utilityCswFrom = rules.utilityInCswChargedFrom ? new Date(`${rules.utilityInCswChargedFrom}T00:00:00Z`) : null;
  const fepDays = options.fepDays ?? rules.fepWindowDays ?? 7;
  const fepWindowMs = fepDays * DAY;
  const fepPostWindowMs = (rules.fepWindowHoursPost ?? 72) * HOUR;
  const paidExemptUntil = rules.paidExemptUntil ? new Date(`${rules.paidExemptUntil}T23:59:59Z`) : null;
  const cswMs = (rules.cswHours ?? 24) * HOUR;
  const tiersEnabled = options.tiers !== false && rules.volumeTiersEnabled !== false;
  const currency = rateBook.currency ?? 'USD';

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
  // A month of webhooks is hundreds of thousands of events: pushing the map
  // values with a spread would overflow the call stack.
  for (const event of byId.values()) outbound.push(event);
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
      referralTimes.get(key).push({ at: event.ts.getTime(), source: event.referralSource ?? 'ad' });
    }
  }
  for (const list of inboundTimes.values()) list.sort((a, b) => a - b);
  for (const list of referralTimes.values()) list.sort((a, b) => a.at - b.at);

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
    if (!times || !ts) return null;
    const t = ts.getTime();
    let found = null;
    for (const entry of times) { if (entry.at <= t && t - entry.at <= cswMs) found = entry; }
    return found;
  };

  const fepUntil = new Map();
  const postWindows = { opened: 0 };
  const adWindows = { opened: 0 };

  // ---- accumulate --------------------------------------------------------
  const lines = new Map();
  const freeTier = new Map();
  const byTemplate = new Map();
  const totals = {
    delivered: 0, charged: 0, free: 0, inbound: 0,
    notDelivered: 0, failed: 0, unpriced: 0, costMicros: 0, undeliveredUnconfirmed: 0,
    inboundReferrals: 0, uncategorized: 0, outboundProcessed: 0,
  };
  const freeReasons = new Map();
  const reconciliation = { checked: 0, disagreements: [] };
  const unknownBusiness = new Set();
  const tierCounters = new Map();
  const tierStats = new Map();
  const cardsUsed = new Set();
  const missingTiers = new Set();
  let sawUndatedAggregate = false;
  let fallbackTs = null;

  const addLine = (category, market, reason, rateInfo, charged, free, costMicros, tier = null) => {
    const suffix = tier && tier.discountPct > 0 ? `|tier${tier.tier}` : '';
    const key = `${category}|${market?.name ?? 'unknown'}|${reason}${suffix}`;
    if (!lines.has(key)) {
      lines.set(key, {
        category,
        market: market?.name ?? 'unknown',
        marketKey: market?.countries?.[0] ?? null,
        reason,
        rateCategory: rateInfo?.category ?? category,
        rateMicros: rateInfo?.micros ?? null,
        tier: tier ? tier.tier : null,
        tierDiscountPct: tier ? tier.discountPct : null,
        tierUpTo: tier ? tier.upTo : null,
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

  // Volume tiers accrue per month and market-category, across every business
  // number in the portfolio, and only for messages that are charged.
  const chargeThroughTiers = (market, rateInfo, month, count, listMicros) => {
    const key = `${month}|${market.name}|${rateInfo.category}`;
    if (!tierStats.has(key)) {
      tierStats.set(key, {
        month,
        market: market.name,
        category: rateInfo.category,
        charged: 0,
        listCostMicros: 0,
        costMicros: 0,
        tierIndex: 0,
        discountPct: 0,
        nextUpTo: null,
        nextDiscountPct: null,
      });
    }
    const stats = tierStats.get(key);
    const already = tierCounters.get(key) ?? 0;
    const slices = tiersEnabled ? priceWithTiers(market, rateInfo.category, count, already) : null;
    tierCounters.set(key, already + count);
    stats.charged += count;
    stats.listCostMicros += listMicros * count;

    if (!slices) {
      stats.costMicros += listMicros * count;
      if (tiersEnabled && TIERED_CATEGORIES.has(rateInfo.category) && !tierLadder(market, rateInfo.category)) {
        missingTiers.add(market.name);
      }
      return [{ count, rateMicros: listMicros, costMicros: listMicros * count, tier: null }];
    }

    const priced = [];
    for (const slice of slices) {
      const costMicros = slice.rateMicros * slice.count;
      stats.costMicros += costMicros;
      if (slice.discountPct > 0) {
        stats.tierIndex = Math.max(stats.tierIndex, slice.tier);
        stats.discountPct = Math.max(stats.discountPct, slice.discountPct);
      }
      priced.push({ ...slice, costMicros });
    }
    // Where the next discount starts, for the advice section.
    const ladder = tierLadder(market, rateInfo.category);
    if (ladder) {
      const after = already + count;
      const reached = slices.reduce((max, slice) => Math.max(max, slice.discountPct ?? 0), 0);
      const next = ladder.find((tier) => (tier.discountPct ?? 0) > reached && (tier.upTo ?? Infinity) > after);
      if (next && next.upTo != null) {
        stats.nextUpTo = next.upTo;
        stats.nextDiscountPct = next.discountPct;
        stats.messagesToNextTier = next.upTo - after + 1;
      }
    }
    return priced;
  };

  const decide = (event) => {
    const category = event.category ?? 'service';
    const bp = event.businessPhone;
    if (!bp) unknownBusiness.add(event.kind);
    const pair = pairKey(bp, event.to ?? event.from);
    const ts = event.ts ?? fallbackTs;
    const tsMs = ts ? ts.getTime() : null;
    const month = ts ? monthKey(ts, tz) : (options.month ?? null);
    const card = ts ? cardForDate(rateBook, ts, tz) : rateBook.cards[rateBook.cards.length - 1];
    if (card) cardsUsed.add(card.effectiveFrom);

    if (category === 'meta_business_agent') {
      return { reason: REASONS.meta_business_agent, free: event.count, charged: 0, card, month };
    }

    const market = event.market != null ? resolveMarket(card.index, event.market) : resolveMarket(card.index, event.to);
    const rateInfo = market ? rateMicros(market, category, options) : null;

    // The window runs from the first reply that opens it. Messages inside it
    // do not extend it. A referral from a Facebook Page button opens the
    // shorter window Meta documents for it.
    const isFepFlagged = event.pricingType === 'referral_conversion'
      || event.pricingType === 'free_entry_point'
      || event.subtype === 'fep';
    const openUntil = fepUntil.get(pair) ?? 0;
    const inFep = isFepFlagged || (tsMs != null && openUntil > tsMs);
    if (inFep) {
      if (tsMs != null && !(openUntil > tsMs)) fepUntil.set(pair, tsMs + fepWindowMs);
      return { reason: REASONS.fep, market, rateInfo, free: event.count, charged: 0, card, month };
    }
    // A user who arrived from an ad or a Page button opens a window on our
    // first reply: 7 days from an ad, 72 hours from a Page button.
    const referral = tsMs != null ? referralPending(pair, ts) : null;
    if (referral) {
      const windowMs = referral.source === 'post' ? fepPostWindowMs : fepWindowMs;
      if (referral.source === 'post') postWindows.opened += 1;
      else adWindows.opened += 1;
      fepUntil.set(pair, tsMs + windowMs);
      return { reason: REASONS.fep, market, rateInfo, free: event.count, charged: 0, card, month };
    }

    // Meta keeps service messages free beyond the free tier for eligible
    // governments and non-profits; the webhook says so with subtype
    // "paid_exempt".
    if (category === 'service' && event.subtype === 'paid_exempt') {
      const inPolicy = !paidExemptUntil || !ts || ts <= paidExemptUntil;
      if (inPolicy) return { reason: REASONS.paid_exempt, market, rateInfo, free: event.count, charged: 0, card, month };
    }

    if (category === 'service' && serviceChargedFrom && ts && ts < serviceChargedFrom) {
      return { reason: REASONS.service_pre_oct, market, rateInfo, free: event.count, charged: 0, card, month };
    }
    if (category === 'utility' && utilityCswFrom && ts && ts < utilityCswFrom) {
      const open = windowOpen(pair, ts);
      if (open) return { reason: REASONS.utility_csw_pre_oct, market, rateInfo, free: event.count, charged: 0, card, month };
    }

    if (category === 'service' && serviceChargedFrom && ts && ts >= serviceChargedFrom) {
      const bucket = countFreeTier(bp, ts, monthKey(ts, tz));
      const room = Math.max(0, bucket.limit - bucket.used);
      const free = Math.min(room, event.count);
      const charged = event.count - free;
      bucket.used += free;
      bucket.over += charged;
      return { reason: charged > 0 ? REASONS.charged : REASONS.free_tier, market, rateInfo, free, charged, tierSplit: true, card, month };
    }

    return { reason: REASONS.charged, market, rateInfo, free: 0, charged: event.count, card, month };
  };

  const recordTemplate = (category, template, delivered, charged, costMicros, market, card) => {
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
    if (market && card) {
      const utilRate = rateMicros(market, 'utility', options);
      t.utilityCostMicros += (utilRate?.micros ?? 0) * charged;
      t.markets.add(market.name);
    }
  };

  const record = (event, outcome) => {
    const category = event.category ?? 'service';
    if (!event.category) totals.uncategorized += event.count;
    const listMicros = outcome.rateInfo?.micros ?? null;
    let costMicros = 0;

    if (outcome.charged > 0) {
      if (listMicros == null) {
        totals.unpriced += outcome.charged;
        addLine(category, outcome.market, REASONS.charged, null, outcome.charged, 0, 0);
      } else if (tiersEnabled && TIERED_CATEGORIES.has(outcome.rateInfo.category)
        && outcome.market && outcome.month) {
        const priced = chargeThroughTiers(outcome.market, outcome.rateInfo, outcome.month, outcome.charged, listMicros);
        for (const slice of priced) {
          costMicros += slice.costMicros;
          addLine(category, outcome.market, REASONS.charged, { ...outcome.rateInfo, micros: slice.rateMicros }, slice.count, 0, slice.costMicros, slice.tier != null ? slice : null);
        }
      } else {
        costMicros = listMicros * outcome.charged;
        addLine(category, outcome.market, REASONS.charged, outcome.rateInfo, outcome.charged, 0, costMicros);
      }
    }

    if (outcome.tierSplit) {
      // Two lines on purpose: the free tier and the messages above it read
      // better apart than as one mixed row.
      if (outcome.free > 0) {
        addLine(category, outcome.market, REASONS.free_tier, outcome.rateInfo, 0, outcome.free, 0);
        addFreeReason(REASONS.free_tier, category, outcome.free, listMicros != null ? listMicros * outcome.free : 0);
      }
    } else if (outcome.charged === 0 && outcome.free > 0) {
      addLine(category, outcome.market, outcome.reason, outcome.rateInfo, 0, outcome.free, 0);
      addFreeReason(outcome.reason, category, outcome.free, listMicros != null ? listMicros * outcome.free : 0);
    }

    totals.charged += outcome.charged;
    totals.free += outcome.free;
    totals.costMicros += costMicros;

    recordTemplate(category, event.template, event.count, outcome.charged, costMicros, outcome.market, outcome.card);
    return costMicros;
  };

  for (const event of outbound) {
    const delivered = DELIVERED_STATUSES.has(event.status);
    totals.outboundProcessed += 1;
    if (!delivered) {
      totals.notDelivered += 1;
      if (event.status === 'sent') totals.undeliveredUnconfirmed += 1;
      if (event.status === 'failed') totals.failed += 1;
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
    totals.outboundProcessed += row.count;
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
  if (missingTiers.size) {
    const names = [...missingTiers].sort().join(', ');
    warnings.push(`No volume-tier rates for ${names} on the rate card in effect: utility and authentication are priced at list rate, which is the upper bound. Add the card's tier table to the rate file to price the discount.`);
  }
  if (reconciliation.disagreements.length) {
    warnings.push(`${reconciliation.disagreements.length} of ${reconciliation.checked} messages carry a "billable" flag from Meta that disagrees with these rules. Check those before you trust the total.`);
  }
  if (adWindows.opened && options.fepDays == null) {
    notes.push(`${adWindows.opened} free entry point window${adWindows.opened === 1 ? ' was' : 's were'} opened from an ad and priced at ${fepDays} days, the longer of the two figures Meta publishes: its business site says 72 hours. Pass --fep-days 3 to price the shorter one.`);
  }
  if (postWindows.opened) {
    notes.push(`${postWindows.opened} free entry point window${postWindows.opened === 1 ? ' was' : 's were'} opened from a Facebook Page button: 72 hours, the window Meta documents for a post, not the 7 days it documents for an ad.`);
  }
  if (cardsUsed.size > 1) {
    notes.push(`This bill spans ${cardsUsed.size} rate cards (${[...cardsUsed].sort().join(', ')}): every message was priced on the card in effect on the day it was delivered.`);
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

  const volumeTiers = [...tierStats.values()]
    .map((stats) => ({
      ...stats,
      savedMicros: stats.listCostMicros - stats.costMicros,
      effectiveDiscountPct: stats.listCostMicros
        ? Math.round(((stats.listCostMicros - stats.costMicros) / stats.listCostMicros) * 1000) / 10
        : 0,
    }))
    .filter((stats) => stats.charged > 0)
    .sort((a, b) => b.savedMicros - a.savedMicros || a.month.localeCompare(b.month));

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
    volumeTiers,
    reconciliation,
    warnings,
    notes,
    rates: {
      path: rateBook.path ?? null,
      effectiveFrom: cardForMonth(rateBook, options.month ?? period.months[0])?.effectiveFrom ?? null,
      rateCard: cardForMonth(rateBook, options.month ?? period.months[0])?.rateCard ?? null,
      source: (cardForMonth(rateBook, options.month ?? period.months[0])?.source ?? rateBook.cards[0].source ?? null),
      nextCard: rateBook.cards.length > 1
        ? { effectiveFrom: rateBook.cards[rateBook.cards.length - 1].effectiveFrom, affects: rateBook.cards[rateBook.cards.length - 1].note ?? '' }
        : null,
      cards: rateBook.cards.map((card) => ({ effectiveFrom: card.effectiveFrom, rateCard: card.rateCard })),
      cardsUsed: [...cardsUsed].sort(),
      freeTierLimit,
      fepWindowDays: fepDays,
      tiersEnabled,
    },
  };
}
