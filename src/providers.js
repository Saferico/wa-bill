// What the Business Solution Provider adds to Meta's bill.
//
// Meta's rates are only part of what a business pays: almost every business
// sends through a provider, and the provider charges its own fee on top. The
// invoice in the finance folder is Meta + provider + tax, so the tool has to
// model the provider to explain it.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMicros, group } from './util.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_PROVIDERS_PATH = resolve(HERE, '..', 'data', 'providers.json');

export function loadProviders(path = DEFAULT_PROVIDERS_PATH) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read provider file ${path}: ${err.message}`);
  }
  if (!data.providers || typeof data.providers !== 'object') {
    throw new Error(`provider file ${path} has no "providers" object`);
  }
  for (const [key, provider] of Object.entries(data.providers)) {
    if (provider.modelled === false) continue;
    for (const field of ['perMessageOut', 'perMessageIn', 'perFailedMessage', 'monthlyPerNumber', 'marketingSurchargePct']) {
      if (provider[field] != null && (typeof provider[field] !== 'number' || provider[field] < 0)) {
        throw new Error(`provider "${key}" has an invalid ${field}`);
      }
    }
  }
  return { ...data, path };
}

export function findProvider(store, name) {
  if (!name) return null;
  const key = String(name).trim().toLowerCase();
  const direct = store.providers[key];
  if (direct) return { key, ...direct };
  const byName = Object.entries(store.providers).find(([, p]) => p.name.toLowerCase() === key);
  if (byName) return { key: byName[0], ...byName[1] };
  throw new Error(`unknown provider "${name}". Known: ${Object.keys(store.providers).join(', ')}`);
}

// The counts a provider bills on: every outbound message it processes (Meta
// charges on delivery, a provider often charges on send), every inbound
// message, and every message that failed.
export function providerCounts(bill) {
  return {
    outbound: (bill.totals.delivered ?? 0) + (bill.totals.notDelivered ?? 0),
    delivered: bill.totals.delivered ?? 0,
    inbound: bill.totals.inbound ?? 0,
    failed: bill.totals.failed ?? 0,
    numbers: Math.max(1, bill.businessPhones?.length ?? 0),
    marketingCostMicros: bill.byCategory.find((c) => c.category === 'marketing')?.costMicros ?? 0,
    metaCostMicros: bill.totals.costMicros ?? 0,
  };
}

export function computeProviderFees(provider, bill) {
  if (!provider) return null;
  const counts = providerCounts(bill);
  const fees = [];
  const add = (id, label, quantity, unitMicros) => {
    if (!quantity || !unitMicros) return;
    fees.push({ id, label, quantity, unitMicros, amountMicros: quantity * unitMicros });
  };

  add('outbound', `outbound messages (${group(counts.outbound)})`, counts.outbound, toMicros(provider.perMessageOut ?? 0));
  add('inbound', `messages from customers (${group(counts.inbound)})`, counts.inbound, toMicros(provider.perMessageIn ?? 0));
  add('failed', `messages that failed (${group(counts.failed)})`, counts.failed, toMicros(provider.perFailedMessage ?? 0));
  add('plan', `plan fee per number (${group(counts.numbers)})`, counts.numbers, toMicros(provider.monthlyPerNumber ?? 0));

  const surchargePct = provider.marketingSurchargePct ?? 0;
  if (surchargePct > 0 && counts.marketingCostMicros > 0) {
    const amountMicros = Math.round(counts.marketingCostMicros * (surchargePct / 100));
    fees.push({
      id: 'marketing-surcharge',
      label: `marketing surcharge (${surchargePct}% of Meta's marketing cost)`,
      quantity: null,
      unitMicros: null,
      amountMicros,
    });
  }

  const totalMicros = fees.reduce((sum, fee) => sum + fee.amountMicros, 0);
  return {
    key: provider.key ?? null,
    name: provider.name ?? provider.key ?? 'provider',
    modelled: provider.modelled !== false,
    currency: provider.currency ?? 'USD',
    source: provider.source ?? null,
    note: provider.note ?? null,
    counts,
    fees,
    totalMicros,
    invoiceMicros: counts.metaCostMicros + totalMicros,
    shareOfInvoice: counts.metaCostMicros + totalMicros > 0
      ? totalMicros / (counts.metaCostMicros + totalMicros)
      : 0,
  };
}

// Every modelled provider priced on the same month, so the choice of provider
// can be compared on this bill's actual mix rather than a hypothetical one.
export function compareProviders(store, bill) {
  const rows = [];
  for (const [key, provider] of Object.entries(store.providers)) {
    if (provider.modelled === false) {
      rows.push({
        key,
        name: provider.name,
        modelled: false,
        note: provider.note,
        source: provider.source ?? null,
        totalMicros: null,
        invoiceMicros: null,
      });
      continue;
    }
    const priced = computeProviderFees({ key, ...provider }, bill);
    rows.push({
      key,
      name: priced.name,
      modelled: true,
      providerMicros: priced.totalMicros,
      metaMicros: priced.counts.metaCostMicros,
      invoiceMicros: priced.invoiceMicros,
      note: provider.note ?? null,
      source: provider.source ?? null,
    });
  }
  return rows.sort((a, b) => {
    if (a.modelled !== b.modelled) return a.modelled ? -1 : 1;
    if (!a.modelled) return a.name.localeCompare(b.name);
    return a.invoiceMicros - b.invoiceMicros;
  });
}
