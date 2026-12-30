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

  out.push(`wa-bill ${ctx.version ?? ''}`.trim() + ' - WhatsApp Cloud API bill explainer');
  out.push(...headline(bill, money));

  if (ctx.input) push(kv('Input', `${ctx.input.label} (${ctx.input.format})`));
  const rates = bill.rates;
  push(kv('Rates', `${rates.rateCard ?? 'rate file'}  ${shortPath(rates.path)}`));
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
  push(`  ${rates.source ?? 'https://developers.facebook.com/docs/whatsapp/pricing'}`);
  if (rates.nextCard) {
    for (const line of wrap(`Next card ${rates.nextCard.effectiveFrom}: ${rates.nextCard.affects}`, WIDTH - 2)) push(`  ${line}`);
  }

  return `${out.join('\n')}\n`;
}

// The headline. A merchant screenshots this part.
function headline(bill, money) {
  const inner = WIDTH - 2;
  const lines = [
    `TOTAL BILL   ${money(bill.totals.costMicros)}`,
    `${periodShort(bill)} - ${group(bill.totals.delivered)} delivered, `
      + `${group(bill.totals.charged)} charged, ${group(bill.totals.free)} free`,
  ];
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
    return `${titleCase(line.category)} - ${line.market}${suffix}`;
  }
  return `free: ${shortReason(line.reason)} - ${titleCase(line.category)}, ${line.market}`;
}

function shortReason(reason) {
  switch (reason) {
    case REASONS.free_tier: return 'service tier';
    case REASONS.fep: return 'ad window';
    case REASONS.service_pre_oct: return 'service was free before 1 Oct';
    case REASONS.utility_csw_pre_oct: return 'utility in window before 1 Oct';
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
