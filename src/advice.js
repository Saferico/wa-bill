// Turns the bill into "what to change next". Every number here is derived from
// the same lines the bill shows, so a reader can check it by hand.

import { formatMoney, monthLabel, percent, group } from './util.js';
import { REASONS } from './bill.js';

// Words that usually mean a template is transactional. Meta's own example
// marks a "cart abandonment reminder" as marketing, so cart/reminder are
// deliberately absent: a wrong reclassification is rejected on review.
const UTILITY_WORDS = [
  'order', 'invoice', 'receipt', 'payment', 'paid', 'refund', 'dispatch',
  'shipping', 'shipped', 'delivery', 'delivered', 'out_for_delivery',
  'appointment', 'booking', 'reschedul', 'renewal', 'subscription', 'statement',
  'ticket', 'boarding', 'check_in', 'checkin', 'verify', 'verification', 'otp',
  'password', 'transaction', 'transfer', 'balance', 'overdue', 'expiry',
  'expiring', 'confirmation', 'confirmed',
];

export function buildAdvice(bill, options = {}, extras = {}) {
  const findings = [];
  const total = bill.totals.costMicros;
  const money = (m) => formatMoney(m, bill.currency);

  // 1. where the money goes
  const top = bill.byCategory[0];
  if (top && total > 0) {
    findings.push({
      id: 'top-driver',
      severity: 'high',
      title: `${capitalize(top.category)} is ${percent(top.costMicros, total)} of the bill`,
      detail: `${group(top.charged)} charged ${top.category} messages cost ${money(top.costMicros)} of ${money(total)}.`,
      savingMicros: null,
    });
  }

  // 2. marketing templates that look like they belong in utility
  const marketing = bill.byTemplate.filter((t) => t.category === 'marketing' && t.charged > 0);
  for (const template of marketing) {
    const hit = UTILITY_WORDS.find((word) => template.template.toLowerCase().includes(word));
    if (!hit) continue;
    const saving = template.costMicros - template.utilityCostMicros;
    if (saving <= 0) continue;
    findings.push({
      id: `reclassify:${template.template}`,
      severity: 'high',
      title: `Move "${template.template}" from marketing to utility`,
      detail: `${group(template.charged)} charged sends cost ${money(template.costMicros)} at marketing rates. `
        + `The same sends at utility rates cost ${money(template.utilityCostMicros)}. `
        + `The name suggests ${hit.replace(/_/g, ' ')} traffic, which Meta prices as utility, `
        + 'but only if the template meets its utility criteria: check the wording before you recategorise.',
      savingMicros: saving,
      template: template.template,
      evidence: { charged: template.charged, markets: template.markets },
    });
  }

  // 3. biggest marketing template regardless of naming
  const biggest = marketing[0];
  if (biggest && !findings.some((f) => f.template === biggest.template)) {
    findings.push({
      id: 'biggest-campaign',
      severity: 'info',
      title: `"${biggest.template}" is your most expensive campaign`,
      detail: `${group(biggest.charged)} sends to ${biggest.markets.join(', ')} cost ${money(biggest.costMicros)}. `
        + 'This is genuine promotional traffic, so the lever is reach and frequency, not category.',
      savingMicros: null,
    });
  }

  // 4. free service tier
  for (const tier of bill.freeTier) {
    const phone = tier.businessPhone ? `+${tier.businessPhone}` : 'your number';
    const used = Math.min(tier.used, tier.limit);
    if (tier.over > 0) {
      const rate = serviceRate(bill);
      findings.push({
        id: `free-tier:${tier.month}:${tier.businessPhone ?? 'unknown'}`,
        severity: 'medium',
        title: `Service messages are ${group(tier.over)} over the free tier on ${phone}`,
        detail: `You used all ${group(tier.limit)} free service messages in ${monthLabel(tier.month)} and paid for ${group(tier.over)} more`
          + (rate ? ` (about ${money(rate * tier.over)}).` : '.')
          + ' The tier resets on the 1st and unused messages do not roll over, so the only ways down are fewer '
          + 'non-template replies or more of that traffic inside an ad window.',
        savingMicros: rate ? rate * tier.over : null,
      });
    } else {
      findings.push({
        id: `free-tier:${tier.month}:${tier.businessPhone ?? 'unknown'}`,
        severity: 'info',
        title: `${group(tier.limit - used)} free service messages left on ${phone}`,
        detail: `You used ${group(used)} of ${group(tier.limit)} free service messages in ${monthLabel(tier.month)}. `
          + 'They do not roll over, so anything you send before the reset is already paid for.',
        savingMicros: null,
      });
    }
  }

  // 5. the free entry point window
  const fepRows = bill.freeReasons.filter((r) => r.reason === REASONS.fep);
  const fep = fepRows.length
    ? { count: fepRows.reduce((a, r) => a + r.count, 0), savedMicros: fepRows.reduce((a, r) => a + r.savedMicros, 0) }
    : null;
  const adWindowsKnown = bill.totals.inboundReferrals ?? 0;
  if (fep) {
    findings.push({
      id: 'fep-used',
      severity: 'info',
      title: `${group(fep.count)} messages rode a free entry point window`,
      detail: `Those messages would have cost ${money(fep.savedMicros)}. The window lasts 7 days from your first reply to someone who arrived from a click-to-WhatsApp ad.`,
      savingMicros: null,
    });
  } else if (bill.totals.charged > 0) {
    findings.push({
      id: 'fep-unused',
      severity: 'info',
      title: 'No ad window was detected in this log',
      detail: adWindowsKnown
        ? 'The log has ad referrals but none opened a window, so every business message was priced normally.'
        : 'If customers reach you from click-to-WhatsApp ads, replying within the 24-hour window opens 7 days of free '
          + 'marketing, utility, authentication and service messages to that person. The log carries no ad referral '
          + 'markers, so nothing was priced that way. Include them (the webhook referral object) to see the saving.',
      savingMicros: null,
    });
  }

  // 6. authentication priced at the international rate
  const authRows = bill.lines.filter((l) => l.category === 'authentication'
    && l.reason === REASONS.charged && l.authIntlMicros != null);
  if (authRows.length && !options.homeMarket) {
    const authTotal = authRows.reduce((a, l) => a + l.costMicros, 0);
    const rates = authRows.slice(0, 3)
      .map((l) => `${l.market} ${(l.authIntlMicros / 1e6).toFixed(4)} instead of ${(l.rateMicros / 1e6).toFixed(4)}`)
      .join(', ');
    findings.push({
      id: 'auth-international',
      severity: 'medium',
      title: 'Check whether authentication is billed at the international rate',
      detail: `Meta charges more for authentication when your business is not in the recipient's market: ${rates}. `
        + `Your authentication line is ${money(authTotal)} at local rates. `
        + 'Pass --home-market with your own country code to price it the way Meta does.',
      savingMicros: null,
    });
  }

  // 7. undelivered
  if (bill.totals.notDelivered > 0) {
    const share = bill.totals.notDelivered / (bill.totals.delivered + bill.totals.notDelivered);
    if (share > 0.02) {
      findings.push({
        id: 'undelivered',
        severity: 'info',
        title: `${group(bill.totals.notDelivered)} messages were never delivered`,
        detail: `${percent(bill.totals.notDelivered, bill.totals.delivered + bill.totals.notDelivered)} of the log. `
          + 'They cost nothing, but they are also messages you paid to build and send.',
        savingMicros: null,
      });
    }
  }

  // 8. volume tiers
  const tiered = (bill.volumeTiers ?? []).filter((t) => t.savedMicros > 0);
  if (tiered.length) {
    const saved = tiered.reduce((a, t) => a + t.savedMicros, 0);
    findings.push({
      id: 'tiers-applied',
      severity: 'info',
      title: `Volume tiers took ${money(saved)} off this bill`,
      detail: `${tiered.map((t) => `${t.market} ${t.category} reached ${t.discountPct}%`).join(', ')}. `
        + 'Meta prices each tier only for the messages inside it, and counts the month across your whole business portfolio, '
        + 'so a second number sending the same market-category moves you up the ladder sooner.',
      savingMicros: null,
    });
  }
  const nearTier = (bill.volumeTiers ?? [])
    .filter((t) => t.nextUpTo && t.messagesToNextTier != null && t.messagesToNextTier > 0
      && t.messagesToNextTier <= Math.max(1000, t.charged * 0.5))
    .sort((a, b) => a.messagesToNextTier - b.messagesToNextTier)[0];
  if (nearTier) {
    findings.push({
      id: 'tier-headroom',
      severity: 'info',
      title: `${group(nearTier.messagesToNextTier)} more ${nearTier.category} messages to the next tier (-${nearTier.nextDiscountPct}%)`,
      detail: `${nearTier.market} ${nearTier.category} reached ${group(nearTier.charged)} charged messages this month. `
        + `At ${group(nearTier.nextUpTo)} the rate drops ${nearTier.nextDiscountPct}% for the messages above that line, `
        + 'and the counter resets on the 1st. Consolidating another number onto this portfolio is the usual way to get there.',
      savingMicros: null,
    });
  }

  // 9. the provider's share of the invoice
  const provider = extras.provider;
  if (provider && provider.totalMicros > 0) {
    findings.push({
      id: 'provider-fees',
      severity: 'info',
      title: `${provider.name} adds ${money(provider.totalMicros)} to Meta's ${money(provider.counts.metaCostMicros)}`,
      detail: `${percent(provider.totalMicros, provider.invoiceMicros)} of what you pay is the provider, not Meta. `
        + `${provider.fees.map((f) => `${f.label}: ${money(f.amountMicros)}`).join('; ')}. `
        + 'This is the part a Meta-only calculator cannot see.',
      savingMicros: null,
    });
  }

  // 10. the invoice itself
  const recon = extras.reconciliation;
  if (recon && recon.status !== 'match') {
    if (recon.status === 'missing-fx') {
      findings.push({
        id: 'invoice-gap',
        severity: 'medium',
        title: 'The invoice is in another currency, so it cannot be checked yet',
        detail: `${recon.message}. The log explains ${money(recon.subtotalMicros)} in ${recon.billCurrency} before tax.`,
        savingMicros: null,
      });
    } else {
      const sign = recon.differenceMicros > 0 ? 'more' : 'less';
      findings.push({
        id: 'invoice-gap',
        severity: recon.differenceMicros > 0 ? 'high' : 'medium',
        title: `The invoice is ${money(Math.abs(recon.differenceMicros))} ${sign} than this log explains`,
        detail: `Expected ${money(recon.expectedMicros)} (${money(recon.metaMicros)} of Meta charges`
          + `${recon.providerMicros ? `, ${money(recon.providerMicros)} of provider fees` : ''}`
          + `${recon.taxPct ? `, ${money(recon.taxMicros)} of tax at ${recon.taxPct}%` : ''}), invoice ${money(recon.invoiceMicros)}. `
          + `The causes worth checking first are listed under RECONCILIATION.`,
        savingMicros: null,
      });
    }
  }

  // 11. what changed since the comparison month
  const comparison = extras.comparison;
  if (comparison && comparison.deltaMicros !== 0) {
    const e = comparison.effects;
    const parts = [];
    if (e.volumeMicros) parts.push(`${money(e.volumeMicros)} from volume`);
    if (e.rateMicros) parts.push(`${money(e.rateMicros)} from rates`);
    if (e.otherMicros) parts.push(`${money(e.otherMicros)} from the mix`);
    const top = comparison.lines.find((row) => row.deltaMicros !== 0) ?? comparison.lines[0];
    findings.push({
      id: 'month-change',
      severity: 'high',
      title: `The bill moved ${money(comparison.deltaMicros)} since ${comparison.previous.period.months?.join(', ') || 'the comparison month'}`,
      detail: `${money(comparison.previous.costMicros)} to ${money(comparison.current.costMicros)}: ${parts.join(', ')}. `
        + (top ? `The biggest single mover is ${top.category} to ${top.market}: ${money(top.deltaMicros)} `
          + `(${group(top.previousCharged)} to ${group(top.currentCharged)} charged messages).` : '')
        + ' Volume is the part you chose; rate is the part Meta or your provider changed; the mix is where the traffic moved.',
      savingMicros: null,
    });
  }

  const reclassSaving = findings
    .filter((f) => f.id.startsWith('reclassify:'))
    .reduce((sum, f) => sum + (f.savingMicros ?? 0), 0);

  const projection = {
    nextMonthCostMicros: total,
    nextMonthCostWithFixesMicros: Math.max(0, total - reclassSaving),
    reclassSavingMicros: reclassSaving,
    costPerDeliveredMicros: bill.totals.delivered ? Math.round(total / bill.totals.delivered) : 0,
    costPerThousandMicros: bill.totals.delivered ? Math.round((total / bill.totals.delivered) * 1000) : 0,
    assumptions: [
      'Same volume and mix as this month, at the rates in the rate file.',
      `The free tier of ${group(bill.rates.freeTierLimit)} service messages resets, so any service overage repeats.`,
      bill.rates.tiersEnabled ? 'Volume tiers reset on the 1st too, so the same volume reaches the same tier.' : 'Volume tiers are switched off for this run.',
      'No new campaigns, no price change from Meta.',
    ],
  };

  return {
    findings,
    projection,
    headline: {
      totalMicros: total,
      topCategory: top?.category ?? null,
      topCategoryShare: top ? top.costMicros / total : 0,
      potentialSavingMicros: reclassSaving,
    },
  };
}

function serviceRate(bill) {
  const line = bill.lines.find((l) => l.category === 'service' && l.rateMicros != null);
  return line?.rateMicros ?? null;
}

function capitalize(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
