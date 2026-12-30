// Text and JSON output. Plain ASCII, aligned columns, no colour, every line
// inside 78 characters, so it reads the same in a terminal, a log file, a
// narrow pane or a screenshot.

import { formatMoney, formatMoneyPrecise, formatRate, group, monthLabel, percent, pad } from './util.js';
import { REASONS } from './bill.js';

const WIDTH = 78;

export function renderText(bill, advice, ctx = {}) {
  const out = [];
  const money = (m) => formatMoney(m, bill.currency);
  // An amount under a cent is real money; do not print it as $0.00.
  const exact = (m) => (m > 0 && m < 10_000 ? formatMoneyPrecise(m, 4, bill.currency) : money(m));
  const push = (line = '') => out.push(line);

  out.push(`wa-bill ${ctx.version ?? ''}`.trim() + ' - WhatsApp bill explainer and invoice auditor');
  out.push(...headline(bill, money, ctx.provider));

  if (ctx.input) push(kv('Input', `${ctx.input.label} (${ctx.input.format})`));
  const rates = bill.rates;
  push(kv('Rates', `${rates.rateCard ?? 'rate file'}  ${shortPath(rates.path)}`));
  if (rates.cardsUsed?.length > 1) push(kv('Cards', rates.cardsUsed.join(' then ')));
  if (bill.businessPhones.length) push(kv('Numbers', bill.businessPhones.map((p) => `+${p}`).join(', ')));
  push('');

  // ---- line by line
  const lines = bill.lines
    .filter((l) => l.reason !== REASONS.not_delivered && (l.delivered > 0 || l.costMicros > 0))
    .sort((a, b) => {
      if ((a.reason === REASONS.charged) !== (b.reason === REASONS.charged)) return a.reason === REASONS.charged ? -1 : 1;
      if (a.costMicros !== b.costMicros) return b.costMicros - a.costMicros;
      return a.category.localeCompare(b.category) || a.market.localeCompare(b.market);
    });

  if (lines.length) {
    const labels = lines.map(lineLabel);
    const labelWidth = Math.min(42, Math.max(28, ...labels.map((l) => l.length)));
    const row = (label, msgs, rate, cost, width = labelWidth) => {
      if (label.length > width) {
        push(`  ${label}`);
        push(`  ${pad('', width)}  ${pad(msgs, 8, 'right')}  ${pad(rate, 7, 'right')}  ${pad(cost, 10, 'right')}`);
      } else {
        push(`  ${pad(label, width)}  ${pad(msgs, 8, 'right')}  ${pad(rate, 7, 'right')}  ${pad(cost, 10, 'right')}`);
      }
    };
    push('BILL LINE BY LINE');
    row('LINE ITEM', 'MESSAGES', 'RATE', 'COST');
    for (const [i, line] of lines.entries()) {
      row(labels[i], group(line.delivered), rateText(line), money(line.costMicros));
    }
    push(`  ${'-'.repeat(labelWidth + 32)}`);
    row('TOTAL', group(bill.totals.charged), '', money(bill.totals.costMicros));
    push('');
  }

  // ---- by category
  if (bill.byCategory.length > 1) {
    push('BY CATEGORY');
    const w = Math.max(12, ...bill.byCategory.map((c) => c.category.length));
    push(`  ${pad('CATEGORY', w)}  ${pad('DELIVERED', 9, 'right')}  ${pad('CHARGED', 8, 'right')}  ${pad('FREE', 6, 'right')}  ${pad('COST', 10, 'right')}  ${pad('SHARE', 6, 'right')}`);
    for (const row of bill.byCategory) {
      push(`  ${pad(row.category, w)}  ${pad(group(row.delivered), 9, 'right')}  ${pad(group(row.charged), 8, 'right')}  `
        + `${pad(group(row.free), 6, 'right')}  ${pad(money(row.costMicros), 10, 'right')}  ${pad(percent(row.costMicros, bill.totals.costMicros), 6, 'right')}`);
    }
    push('');
  }

  // ---- by market
  if (bill.byMarket.length > 1) {
    push('BY MARKET');
    const w = Math.max(12, ...bill.byMarket.map((m) => m.market.length));
    push(`  ${pad('MARKET', w)}  ${pad('DELIVERED', 9, 'right')}  ${pad('CHARGED', 8, 'right')}  ${pad('COST', 10, 'right')}  ${pad('SHARE', 6, 'right')}`);
    for (const row of bill.byMarket) {
      push(`  ${pad(row.market, w)}  ${pad(group(row.delivered), 9, 'right')}  ${pad(group(row.charged), 8, 'right')}  `
        + `${pad(money(row.costMicros), 10, 'right')}  ${pad(percent(row.costMicros, bill.totals.costMicros), 6, 'right')}`);
    }
    push('');
  }

  // ---- volume tiers
  if (bill.volumeTiers?.some((t) => t.savedMicros > 0)) {
    push('VOLUME TIERS');
    const rows = bill.volumeTiers.filter((t) => t.savedMicros > 0);
    const w = Math.max('MARKET - CATEGORY'.length, ...rows.map((t) => `${t.market} ${t.category}`.length));
    push(`  ${pad('MARKET - CATEGORY', w)}  ${pad('CHARGED', 9, 'right')}  ${pad('TIER', 7, 'right')}  ${pad('SAVED', 9, 'right')}`);
    for (const row of rows) {
      push(`  ${pad(`${row.market} ${row.category}`, w)}  ${pad(group(row.charged), 9, 'right')}  `
        + `${pad(`-${row.discountPct}%`, 7, 'right')}  ${pad(money(row.savedMicros), 9, 'right')}`);
    }
    const totalSaved = rows.reduce((a, r) => a + r.savedMicros, 0);
    push(`  ${pad('total', w)}  ${pad('', 9)}  ${pad('', 7)}  ${pad(money(totalSaved), 9, 'right')}`);
    push('');
  }

  // ---- free messages
  if (bill.freeReasons.length) {
    push('WHY SOME MESSAGES WERE FREE');
    const rows = bill.freeReasons.map((r) => [`${shortReason(r.reason)} (${r.category})`, group(r.count), exact(r.savedMicros)]);
    const w0 = Math.max(24, ...rows.map((r) => r[0].length));
    push(`  ${pad('REASON', w0)}  ${pad('MESSAGES', 8, 'right')}  ${pad('WOULD HAVE COST', 15, 'right')}`);
    for (const r of rows) {
      push(`  ${pad(r[0], w0)}  ${pad(r[1], 8, 'right')}  ${pad(r[2], 15, 'right')}`);
    }
    push('');
  }

  // ---- what to change
  if (advice.findings.length) {
    push('WHAT TO CHANGE');
    let n = 1;
    for (const finding of advice.findings) {
      const saving = finding.savingMicros ? `  [${exact(finding.savingMicros)}]` : '';
      push(`  ${n}. ${finding.title}${saving}`);
      for (const line of wrap(finding.detail, WIDTH - 5)) push(`     ${line}`);
      n += 1;
    }
    push('');
  }

  // ---- provider fees
  if (ctx.provider) {
    push('PROVIDER FEES');
    push(`  ${ctx.provider.name}`);
    const feeRows = ctx.provider.fees.length
      ? ctx.provider.fees.map((f) => [f.label, money(f.amountMicros)])
      : [['no per-message or plan fee', money(0)]];
    const rows = [
      ...feeRows,
      ['provider fees', money(ctx.provider.totalMicros)],
      ['Meta charges from this log', money(ctx.provider.counts.metaCostMicros)],
      ['INVOICE BEFORE TAX', money(ctx.provider.invoiceMicros)],
    ];
    const w = Math.max(24, ...rows.map((r) => r[0].length));
    for (const [i, row] of rows.entries()) {
      if (i === feeRows.length) push(`  ${'-'.repeat(w + 13)}`);
      push(`  ${pad(row[0], w)}  ${pad(row[1], 11, 'right')}`);
    }
    push('');
  }

  if (ctx.providerComparison?.length) {
      push('WHAT THIS MONTH WOULD COST ELSEWHERE');
      const modelled = ctx.providerComparison.filter((r) => r.modelled);
      const w2 = Math.max(20, ...modelled.map((r) => r.name.length));
      push(`  ${pad('PROVIDER', w2)}  ${pad('ITS FEES', 10, 'right')}  ${pad('TOTAL', 11, 'right')}`);
      for (const row of modelled) {
        push(`  ${pad(row.name, w2)}  ${pad(money(row.providerMicros), 10, 'right')}  ${pad(money(row.invoiceMicros), 11, 'right')}`);
      }
      const unmodelled = ctx.providerComparison.filter((r) => !r.modelled);
      if (unmodelled.length) {
        const note = wrap(`Not modelled here: ${unmodelled.map((r) => r.name).join(', ')} price a monthly plan rather than a per-message fee.`, WIDTH - 6);
        note.forEach((line, i) => push(i === 0 ? `  - ${line}` : `    ${line}`));
      }
      push('');
  }

  // ---- the invoice itself
  if (ctx.reconciliation) {
    const r = ctx.reconciliation;
    push('RECONCILIATION WITH YOUR INVOICE');
    const w = Math.max(24, ...r.lines.map((l) => l.label.length));
    for (const line of r.lines) {
      push(`  ${pad(line.label, w)}  ${pad(formatMoney(line.amountMicros, r.invoiceCurrency), 12, 'right')}`);
    }
    if (r.metaGapMicros != null) {
      push(`  ${pad('the invoice\'s Meta line', w)}  ${pad(formatMoney(r.metaGapMicros, r.invoiceCurrency), 12, 'right')}  vs this log`);
      if (r.metaGapMessages) {
        const note = wrap(`about ${group(Math.abs(r.metaGapMessages))} messages at this month's average rate`, WIDTH - 6);
        note.forEach((line, i) => push(i === 0 ? `      ${line}` : `      ${line}`));
      }
    }
    if (r.providerGapMicros != null) {
      push(`  ${pad('the invoice\'s provider line', w)}  ${pad(formatMoney(r.providerGapMicros, r.invoiceCurrency), 12, 'right')}  vs the model`);
    }
    if (r.status === 'missing-fx') {
      for (const line of wrap(r.message, WIDTH - 4)) push(`  - ${line}`);
    } else {
      push(`  ${pad('invoice', w)}  ${pad(formatMoney(r.invoiceMicros, r.invoiceCurrency), 12, 'right')}`);
      push(`  ${'-'.repeat(w + 14)}`);
      const label = r.status === 'match' ? 'difference (within rounding)' : 'difference, unexplained';
      push(`  ${pad(label, w)}  ${pad(formatMoney(r.differenceMicros, r.invoiceCurrency), 12, 'right')}`);
      if (r.status !== 'match') {
        for (const cause of r.unexplainedCauses) {
          const wrapped = wrap(cause, WIDTH - 6);
          wrapped.forEach((line, i) => push(i === 0 ? `    - ${line}` : `      ${line}`));
        }
      }
    }
    push('');
  }

  // ---- what changed since the comparison month
  if (ctx.comparison) {
    const c = ctx.comparison;
    push(`WHAT CHANGED SINCE ${(c.previous.period.months ?? []).join(', ') || c.label || 'THE COMPARISON MONTH'}`);
    const rows = c.lines.filter((row) => row.deltaMicros !== 0).slice(0, 6).map((row) => [
      `${row.category} - ${row.market}`,
      group(row.previousCharged),
      group(row.currentCharged),
      money(row.deltaMicros),
      row.kind,
    ]);
    if (!rows.length) {
      push('  no charged line moved');
    } else {
      const w = Math.max(20, ...rows.map((r) => r[0].length));
      push(`  ${pad('LINE', w)}  ${pad('BEFORE', 7, 'right')}  ${pad('NOW', 7, 'right')}  ${pad('CHANGE', 11, 'right')}  WHY`);
      for (const row of rows) {
        push(`  ${pad(row[0], w)}  ${pad(row[1], 7, 'right')}  ${pad(row[2], 7, 'right')}  ${pad(row[3], 11, 'right')}  ${row[4]}`);
      }
    }
    const e = c.effects;
    push('');
    push(`  ${pad('total change', 24)}  ${pad(money(c.deltaMicros), 11, 'right')}`);
    push(`  ${pad('from volume', 24)}  ${pad(money(e.volumeMicros), 11, 'right')}`);
    push(`  ${pad('from rates', 24)}  ${pad(money(e.rateMicros), 11, 'right')}`);
    push(`  ${pad('from the mix', 24)}  ${pad(money(e.otherMicros), 11, 'right')}`);
    push('');
  }

  // ---- next month
  const p = advice.projection;
  push('NEXT MONTH AT THE SAME VOLUME');
  push(`  ${pad('projected bill', 30)}  ${pad(money(p.nextMonthCostMicros), 11, 'right')}`);
  if (p.reclassSavingMicros > 0) {
    push(`  ${pad('with the reclassification above', 30)}  ${pad(money(p.nextMonthCostWithFixesMicros), 11, 'right')}`);
  }
  push(`  ${pad('cost per delivered message', 30)}  ${pad(formatMoneyPrecise(p.costPerDeliveredMicros, 4, bill.currency), 11, 'right')}`);
  push(`  ${pad('cost per 1,000 messages', 30)}  ${pad(money(p.costPerThousandMicros), 11, 'right')}`);
  for (const line of p.assumptions) {
    const wrapped = wrap(line, WIDTH - 5);
    wrapped.forEach((text, i) => push(i === 0 ? `  - ${text}` : `    ${text}`));
  }
  push('');

  // ---- notes and warnings
  const notes = [...bill.warnings, ...bill.notes];
  if (notes.length) {
    push('NOTES');
    for (const note of notes) {
      const wrapped = wrap(note, WIDTH - 4);
      wrapped.forEach((line, i) => push(i === 0 ? `  - ${line}` : `    ${line}`));
    }
    push('');
  }

  // ---- where the numbers came from
  for (const line of wrap(`Rates are Meta's published per-message rates, effective ${rates.effectiveFrom ?? 'unknown'}. Check the current card before you rely on these numbers:`, WIDTH)) push(line);
  for (const line of wrap(`  ${rates.source ?? 'https://developers.facebook.com/docs/whatsapp/pricing'}`, WIDTH)) push(line);
  if (rates.nextCard) {
    for (const line of wrap(`Next card ${rates.nextCard.effectiveFrom}: ${rates.nextCard.affects}`, WIDTH - 2)) push(`  ${line}`);
  }

  return `${out.join('\n')}\n`;
}

// The headline. A merchant screenshots this part.
function headline(bill, money, provider) {
  const inner = WIDTH - 2;
  const lines = [
    `TOTAL BILL   ${money(bill.totals.costMicros)}`,
    `${periodShort(bill)} - ${group(bill.totals.delivered)} delivered, `
      + `${group(bill.totals.charged)} charged, ${group(bill.totals.free)} free`,
  ];
  if (provider && provider.totalMicros > 0) {
    lines.push(`WITH ${provider.name.toUpperCase()} FEES   ${money(provider.invoiceMicros)}`);
  }
  if (bill.totals.inbound) {
    lines.push(`${group(bill.totals.inbound)} messages from customers, never charged`);
  }
  const box = [`+${'-'.repeat(inner)}+`];
  for (const line of lines) box.push(`|  ${pad(line.slice(0, inner - 3), inner - 2)}|`);
  box.push(`+${'-'.repeat(inner)}+`);
  return box;
}

function rateText(line) {
  if (line.reason !== REASONS.charged || line.rateMicros == null) return '-';
  return formatRate(line.rateMicros).replace(/0+$/, '').padEnd(6, '0').slice(0, 6);
}

function lineLabel(line) {
  if (line.reason === REASONS.charged) {
    const suffix = line.rateCategory === 'authentication-international' ? ' (intl)' : '';
    const tier = line.tier != null && line.tierDiscountPct > 0 ? ` (tier ${line.tier + 1}, -${line.tierDiscountPct}%)` : '';
    return `${titleCase(line.category)} - ${line.market}${suffix}${tier}`;
  }
  return `free: ${shortReason(line.reason)} - ${titleCase(line.category)}, ${line.market}`;
}

function shortReason(reason) {
  switch (reason) {
    case REASONS.free_tier: return 'service tier';
    case REASONS.fep: return 'ad window';
    case REASONS.service_pre_oct: return 'service was free before 1 Oct';
    case REASONS.utility_csw_pre_oct: return 'utility in window before 1 Oct';
    case REASONS.paid_exempt: return 'government or non-profit policy';
    case REASONS.meta_business_agent: return 'Meta Business Agent';
    default: return reason;
  }
}

function kv(label, value) {
  return `${pad(label, 9)}${value}`;
}

function periodShort(bill) {
  const { from, to, monthOnly, months, timezone } = bill.period;
  if (monthOnly && months?.length) return months.map(monthLabel).join(', ');
  if (from && to) return from === to ? from : `${from} to ${to}`;
  return timezone;
}

function shortPath(path) {
  if (!path) return '';
  const parts = String(path).split('/');
  return parts.length > 2 ? parts.slice(-2).join('/') : path;
}

function titleCase(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function wrap(text, width) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current.length) { current = word; continue; }
    if (current.length + 1 + word.length <= width) current += ` ${word}`;
    else { lines.push(current); current = word; }
  }
  if (current.length) lines.push(current);
  return lines;
}
