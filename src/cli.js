import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { loadRates, buildRateBook, DEFAULT_RATES_PATH } from './rates.js';
import { parseInput } from './parse.js';
import { computeBill } from './bill.js';
import { buildAdvice } from './advice.js';
import { renderText } from './render.js';
import { loadProviders, findProvider, computeProviderFees, compareProviders, DEFAULT_PROVIDERS_PATH } from './providers.js';
import { reconcile, parseInvoiceTotal, parseTaxPct, parseFx } from './invoice.js';
import { compareBills } from './compare.js';
import { normalizePhone } from './util.js';

const USAGE = `wa-bill - explain a WhatsApp Cloud API bill, line by line

Usage
  wa-bill <input> [options]        a webhook dump, a per-message CSV or a usage CSV
  cat dump.json | wa-bill          reads stdin when no input is given

Options
  --rates <file>       rate table to use (default: data/rates.json)
  --month <YYYY-MM>    only count this month
  --business <phone>   only count this business phone number
  --timezone <tz>      timezone for month boundaries and the free tier reset (default UTC)
  --home-market <ISO>  your primary business market (EG, SA, AE...). Authentication sent
                       to other markets is then priced at Meta's international rate
  --no-tiers           price utility and authentication at list rates, ignoring volume tiers
  --fep-days <n>       length of a free entry point window opened from an ad (default 7; Meta's
                       business site says 3)
  --json               machine-readable output
  --out <file>         write the report to a file
  --no-advice          skip the "what to change" section
  -h, --help           show this help
  -v, --version        show the version

Your invoice, not just Meta's part
  --provider <name>        add a provider's fees: twilio, 360dialog, gupshup, meta-direct
  --provider-file <file>   your own provider fees, in the shape of data/providers.json
  --compare-providers      price this month on every provider in the file
  --invoice-total <amt>    the total on the invoice you received
  --invoice-meta <amt>     the Meta line on that invoice, if it itemises one
  --invoice-provider <amt> the provider line on that invoice, if it itemises one
  --invoice-currency <ISO> the invoice currency (default: the rate card currency)
  --fx <rate>              units of invoice currency per 1 unit of the rate card currency
  --tax <pct>              tax rate on the invoice, such as 14

Why the bill moved
  --compare <file>     another month's log; the report shows what changed and why

Examples
  wa-bill examples/october-usage.csv
  wa-bill webhooks.ndjson --month 2026-10 --json
  wa-bill log.csv --timezone Africa/Cairo --home-market EG
  wa-bill log.csv --provider twilio --invoice-total 2027.44 --tax 14
  wa-bill november.csv --compare october.csv
`;

export function run(argv, io = {}) {
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr(`wa-bill: ${err.message}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.help) { stdout(USAGE); return 0; }
  if (parsed.version) { stdout(`${version()}\n`); return 0; }

  let rates;
  try {
    rates = loadRates(parsed.rates);
  } catch (err) {
    stderr(`wa-bill: ${err.message}\n`);
    return 1;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: parsed.timezone });
  } catch {
    stderr(`wa-bill: unknown timezone "${parsed.timezone}". Use an IANA name such as Africa/Cairo.\n`);
    return 2;
  }
  if (parsed.homeMarket && !/^[A-Za-z]{2}$/.test(parsed.homeMarket)) {
    stderr(`wa-bill: --home-market takes a two-letter country code such as EG, SA or AE\n`);
    return 2;
  }
  if (parsed.month && !/^\d{4}-\d{2}$/.test(parsed.month)) {
    stderr(`wa-bill: --month takes YYYY-MM, got "${parsed.month}"\n`);
    return 2;
  }
  if (parsed.invoiceCurrency && !/^[A-Za-z]{3}$/.test(parsed.invoiceCurrency)) {
    stderr(`wa-bill: --invoice-currency takes a three-letter code such as USD, EGP or SAR\n`);
    return 2;
  }

  const book = buildRateBook(rates);
  const sources = parsed.inputs.length ? parsed.inputs : ['-'];
  const loaded = readSources(sources, parsed, stderr);
  if (loaded.error) return loaded.error;

  const billOptions = {
    timezone: parsed.timezone,
    month: parsed.month,
    business: parsed.business,
    homeMarket: parsed.homeMarket,
    tiers: parsed.tiers,
    fepDays: parsed.fepDays,
  };
  const bill = computeBill({ events: loaded.events, book, options: billOptions });
  bill.notes.unshift(...loaded.parseNotes);

  // ---- provider fees
  let providerStore = null;
  let provider = null;
  let providerComparison = null;
  try {
    if (parsed.provider || parsed.compareProviders) {
      providerStore = loadProviders(parsed.providerFile ?? DEFAULT_PROVIDERS_PATH);
      if (parsed.provider) provider = computeProviderFees(findProvider(providerStore, parsed.provider), bill);
      if (parsed.compareProviders) providerComparison = compareProviders(providerStore, bill);
    }
  } catch (err) {
    stderr(`wa-bill: ${err.message}\n`);
    return 1;
  }

  // ---- the invoice
  let reconciliation = null;
  try {
    if (parsed.invoiceTotal != null || parsed.invoiceMeta != null) {
      const currency = parsed.invoiceCurrency ?? bill.currency;
      reconciliation = reconcile({
        bill,
        provider,
        invoice: {
          totalMicros: parsed.invoiceTotal,
          metaMicros: parsed.invoiceMeta,
          providerMicros: parsed.invoiceProvider,
          currency,
          fx: parsed.fx ?? (currency === bill.currency ? 1 : null),
          taxPct: parsed.tax,
        },
      });
      const fx = reconciliation?.fx ?? 1;
      if (reconciliation && parsed.invoiceMeta != null) {
        reconciliation.metaGapMicros = parsed.invoiceMeta - Math.round(reconciliation.metaMicros * fx);
        const averageRate = bill.totals.charged ? bill.totals.costMicros / bill.totals.charged : 0;
        reconciliation.metaGapMessages = averageRate > 0
          ? Math.round(reconciliation.metaGapMicros / averageRate)
          : null;
      }
      if (reconciliation && parsed.invoiceProvider != null && provider) {
        reconciliation.providerGapMicros = parsed.invoiceProvider - Math.round(provider.totalMicros * fx);
      }
    }
  } catch (err) {
    stderr(`wa-bill: ${err.message}\n`);
    return 1;
  }

  // ---- what changed since the comparison month
  let comparison = null;
  if (parsed.compare) {
    const previous = readSources([parsed.compare], parsed, stderr);
    if (previous.error) return previous.error;
    const previousBill = computeBill({ events: previous.events, book, options: billOptions });
    comparison = compareBills(bill, previousBill);
    comparison.label = basename(parsed.compare);
  }

  const advice = buildAdvice(bill, parsed, { provider, reconciliation, comparison });
  if (parsed.noAdvice) advice.findings = [];

  const input = {
    label: sources.map((s) => (s === '-' ? '<stdin>' : basename(s))).join(', '),
    format: [...new Set(loaded.formats)].join(' + '),
    rows: loaded.rows,
  };

  let output;
  if (parsed.json) {
    output = `${JSON.stringify({
      tool: 'wa-bill',
      version: version(),
      generatedAt: new Date().toISOString(),
      input: { sources: sources.map((s) => (s === '-' ? '<stdin>' : s)), format: input.format, records: loaded.rows },
      options: {
        timezone: parsed.timezone,
        month: parsed.month,
        business: parsed.business,
        homeMarket: parsed.homeMarket,
        tiers: parsed.tiers,
        provider: parsed.provider ?? null,
        compare: parsed.compare ?? null,
      },
      period: bill.period,
      businessPhones: bill.businessPhones,
      currency: bill.currency,
      rates: bill.rates,
      totals: {
        ...bill.totals,
        cost: bill.totals.costMicros / 1_000_000,
        costMicros: bill.totals.costMicros,
        invoiceMicros: provider ? provider.invoiceMicros : bill.totals.costMicros,
      },
      lines: bill.lines,
      byCategory: bill.byCategory,
      byMarket: bill.byMarket,
      byTemplate: bill.byTemplate,
      freeTier: bill.freeTier,
      freeReasons: bill.freeReasons,
      volumeTiers: bill.volumeTiers,
      provider,
      providerComparison,
      reconciliation,
      comparison,
      reconciliationMeta: bill.reconciliation,
      findings: advice.findings,
      projection: advice.projection,
      warnings: bill.warnings,
      notes: bill.notes,
    }, null, 2)}\n`;
  } else {
    output = renderText(bill, advice, {
      version: version(),
      input,
      provider,
      providerComparison,
      reconciliation,
      comparison,
    });
  }

  if (parsed.out) {
    try {
      writeFileSync(parsed.out, output);
    } catch (err) {
      stderr(`wa-bill: cannot write ${parsed.out}: ${err.message}\n`);
      return 1;
    }
    stderr(`wa-bill: wrote ${parsed.out}\n`);
  } else {
    stdout(output);
  }
  return 0;
}

function readSources(sources, parsed, stderr) {
  const events = [];
  const formats = [];
  const parseNotes = [];
  let rows = 0;

  for (const source of sources) {
    let text;
    try {
      text = source === '-' ? readFileSync(0, 'utf8') : readFileSync(source, 'utf8');
    } catch (err) {
      stderr(`wa-bill: cannot read ${source}: ${err.message}\n`);
      return { error: 1 };
    }
    try {
      const result = parseInput(text, parsed);
      for (const event of result.events) events.push(event);
      formats.push(result.format);
      parseNotes.push(...result.notes);
      rows += result.events.length;
    } catch (err) {
      stderr(`wa-bill: ${source}: ${err.message}\n`);
      return { error: 1 };
    }
  }
  return { events, formats, parseNotes, rows };
}

function parseArgs(argv) {
  const result = {
    inputs: [], rates: DEFAULT_RATES_PATH, month: null, business: null,
    timezone: 'UTC', homeMarket: null, json: false, out: null, noAdvice: false,
    help: false, version: false, tiers: true,
    provider: null, providerFile: null, compareProviders: false,
    invoiceTotal: null, invoiceMeta: null, invoiceProvider: null,
    invoiceCurrency: null, fx: null, tax: 0,
    compare: null, fepDays: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value == null) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '-h': case '--help': result.help = true; break;
      case '-v': case '--version': result.version = true; break;
      case '--json': result.json = true; break;
      case '--home-market': result.homeMarket = next(); break;
      case '--no-advice': result.noAdvice = true; break;
      case '--rates': result.rates = next(); break;
      case '--month': result.month = next(); break;
      case '--business': {
        const raw = next();
        const digits = normalizePhone(raw);
        if (!digits || digits.length < 7) throw new Error(`--business needs a phone number, got "${raw}"`);
        result.business = digits;
        break;
      }
      case '--timezone': case '--tz': result.timezone = next(); break;
      case '--out': result.out = next(); break;
      case '--no-tiers': result.tiers = false; break;
      case '--fep-days': {
        const days = Number(next());
        if (!Number.isFinite(days) || days <= 0 || days > 30) throw new Error('--fep-days needs a number of days between 1 and 30');
        result.fepDays = days;
        break;
      }
      case '--provider': result.provider = next(); break;
      case '--provider-file': result.providerFile = next(); break;
      case '--compare-providers': result.compareProviders = true; break;
      case '--invoice-total': result.invoiceTotal = parseInvoiceTotal(next()); break;
      case '--invoice-meta': result.invoiceMeta = parseInvoiceTotal(next()); break;
      case '--invoice-provider': result.invoiceProvider = parseInvoiceTotal(next()); break;
      case '--invoice-currency': result.invoiceCurrency = next().toUpperCase(); break;
      case '--fx': result.fx = parseFx(next()); break;
      case '--tax': result.tax = parseTaxPct(next()); break;
      case '--compare': result.compare = next(); break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
        result.inputs.push(arg);
    }
  }
  return result;
}

function version() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}
