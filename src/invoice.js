// Reconciling the log against the invoice the finance team actually received.
//
// A log explains Meta's per-message charges. An invoice is that, plus the
// provider, plus tax, in the currency the account is billed in. This module
// puts the two side by side and names what is left over, instead of leaving
// the reader to wonder whether the log or the invoice is wrong.

const DEFAULT_TOLERANCE_MICROS = 10_000; // one cent in the invoice currency

export function reconcile({ bill, provider, invoice }) {
  if (!invoice || invoice.totalMicros == null) return null;

  const metaMicros = bill.totals.costMicros ?? 0;
  const providerMicros = provider?.totalMicros ?? 0;
  const subtotalMicros = metaMicros + providerMicros;
  const billCurrency = bill.currency ?? 'USD';
  const invoiceCurrency = invoice.currency ?? billCurrency;
  const fx = invoice.fx ?? (invoiceCurrency === billCurrency ? 1 : null);

  const inInvoice = (micros) => Math.round(micros * (fx ?? 1));
  const lines = [
    { id: 'meta', label: 'Meta charges from this log', amountMicros: inInvoice(metaMicros) },
  ];
  if (provider) lines.push({ id: 'provider', label: `${provider.name} fees`, amountMicros: inInvoice(providerMicros) });

  if (fx == null) {
    return {
      status: 'missing-fx',
      billCurrency,
      invoiceCurrency,
      lines,
      subtotalMicros,
      invoiceMicros: invoice.totalMicros,
      message: `the invoice is in ${invoiceCurrency} and the rate card is in ${billCurrency}: pass --fx with the rate you were billed at`,
    };
  }

  const convertedMicros = Math.round(subtotalMicros * fx);
  const taxPct = invoice.taxPct ?? 0;
  const taxMicros = Math.round(convertedMicros * (taxPct / 100));
  const expectedMicros = convertedMicros + taxMicros;
  const differenceMicros = invoice.totalMicros - expectedMicros;
  const toleranceMicros = invoice.toleranceMicros ?? DEFAULT_TOLERANCE_MICROS;
  const status = Math.abs(differenceMicros) <= toleranceMicros
    ? 'match'
    : differenceMicros > 0 ? 'invoice-higher' : 'invoice-lower';

  lines.push({ id: 'subtotal', label: `expected before tax${fx !== 1 ? ` (at 1 ${billCurrency} = ${fx} ${invoiceCurrency})` : ''}`, amountMicros: convertedMicros });
  if (taxPct > 0) lines.push({ id: 'tax', label: `tax at ${taxPct}%`, amountMicros: taxMicros });
  lines.push({ id: 'expected', label: 'expected total', amountMicros: expectedMicros });

  return {
    status,
    billCurrency,
    invoiceCurrency,
    fx,
    taxPct,
    lines,
    metaMicros,
    providerMicros,
    subtotalMicros,
    convertedMicros,
    taxMicros,
    expectedMicros,
    invoiceMicros: invoice.totalMicros,
    differenceMicros,
    toleranceMicros,
    differenceShare: expectedMicros ? differenceMicros / expectedMicros : null,
    unexplainedCauses: status === 'match' ? [] : causes({ differenceMicros, expectedMicros, invoice }),
  };
}

// The plausible explanations, in the order a reader should check them. These
// are prompts, not conclusions: the tool cannot see the invoice.
function causes({ differenceMicros, expectedMicros, invoice }) {
  const out = [];
  if (!invoice.taxPct) {
    out.push('tax: the invoice may add VAT or sales tax the log cannot show (pass --tax to include it)');
  }
  if (differenceMicros > 0) {
    out.push('charges outside this log: messages on another number, another Messaging account, or a month the log does not cover');
    out.push('provider add-ons: extra numbers, seats, add-on products or a plan upgrade the fee model does not include');
  } else {
    out.push('credits: a promotional credit, a refund or a dispute adjustment on the invoice');
    out.push('messages priced here that Meta did not bill: check the reconciliation warnings for the count');
  }
  if (expectedMicros && Math.abs(differenceMicros) / expectedMicros < 0.02) {
    out.push('rounding and per-line rounding in the provider\'s invoice');
  }
  return out;
}

export function parseInvoiceTotal(value) {
  if (value == null || value === '') return null;
  const cleaned = String(value).replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  const number = Number(cleaned);
  if (!cleaned || !/[0-9]/.test(cleaned) || !Number.isFinite(number)) {
    throw new Error(`--invoice-total needs a number, got "${value}"`);
  }
  return Math.round(number * 1_000_000);
}

export function parseTaxPct(value) {
  if (value == null || value === '') return 0;
  const number = Number(String(value).replace('%', ''));
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    throw new Error(`--tax needs a percentage between 0 and 100, got "${value}"`);
  }
  return number;
}

export function parseFx(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`--fx needs a positive rate, got "${value}"`);
  return number;
}
