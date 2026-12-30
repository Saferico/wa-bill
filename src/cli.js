import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { loadRates, buildRateIndex, DEFAULT_RATES_PATH } from './rates.js';
import { parseInput } from './parse.js';
import { computeBill } from './bill.js';
import { buildAdvice } from './advice.js';
import { renderText } from './render.js';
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
  --json               machine-readable output
  --out <file>         write the report to a file
  --no-advice          skip the "what to change" section
  -h, --help           show this help
  -v, --version        show the version

Examples
  wa-bill examples/october-usage.csv
  wa-bill webhooks.ndjson --month 2026-10 --json
  wa-bill log.csv --timezone Africa/Cairo --home-market EG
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

  const sources = parsed.inputs.length ? parsed.inputs : ['-'];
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
      return 1;
    }
    try {
      const result = parseInput(text, parsed);
      events.push(...result.events);
      formats.push(result.format);
      parseNotes.push(...result.notes);
      rows += result.events.length;
    } catch (err) {
      stderr(`wa-bill: ${source}: ${err.message}\n`);
      return 1;
    }
  }

  const index = buildRateIndex(rates);
  const bill = computeBill({
    events,
    index,
    options: {
      timezone: parsed.timezone,
      month: parsed.month,
      business: parsed.business,
      homeMarket: parsed.homeMarket,
    },
  });
  bill.notes.unshift(...parseNotes);
  const advice = buildAdvice(bill, parsed);
  if (parsed.noAdvice) advice.findings = [];

  const input = {
    label: sources.map((s) => (s === '-' ? '<stdin>' : basename(s))).join(', '),
    format: [...new Set(formats)].join(' + '),
    rows,
  };

  let output;
  if (parsed.json) {
    output = `${JSON.stringify({
      tool: 'wa-bill',
      version: version(),
      generatedAt: new Date().toISOString(),
      input: { sources: sources.map((s) => (s === '-' ? '<stdin>' : s)), format: input.format, records: rows },
      options: {
        timezone: parsed.timezone,
        month: parsed.month,
        business: parsed.business,
        homeMarket: parsed.homeMarket,
      },
      period: bill.period,
      businessPhones: bill.businessPhones,
      currency: bill.currency,
      rates: bill.rates,
      totals: {
        ...bill.totals,
        cost: bill.totals.costMicros / 1_000_000,
        costMicros: bill.totals.costMicros,
      },
      lines: bill.lines,
      byCategory: bill.byCategory,
      byMarket: bill.byMarket,
      byTemplate: bill.byTemplate,
      freeTier: bill.freeTier,
      freeReasons: bill.freeReasons,
      reconciliation: bill.reconciliation,
      findings: advice.findings,
      projection: advice.projection,
      warnings: bill.warnings,
      notes: bill.notes,
    }, null, 2)}\n`;
  } else {
    output = renderText(bill, advice, { version: version(), input });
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

function parseArgs(argv) {
  const result = {
    inputs: [], rates: DEFAULT_RATES_PATH, month: null, business: null,
    timezone: 'UTC', homeMarket: null, json: false, out: null, noAdvice: false,
    help: false, version: false,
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
