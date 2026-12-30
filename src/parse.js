// Input parsing. Three shapes are accepted, detected from the content:
//
//   1. webhook payloads  - one or more WhatsApp Cloud API webhook bodies
//                          (JSON, or NDJSON with one payload per line)
//   2. a per-message log - CSV with one row per message/status
//   3. a usage export    - CSV with one row per market/category/template count
//
// Everything is normalised to a flat list of events. Nothing here decides
// what was charged; that is bill.js.

import { parseTimestamp, normalizePhone } from './util.js';

const STATUS_RANK = { failed: 0, sent: 1, delivered: 2, read: 3 };

export const DELIVERED_STATUSES = new Set(['delivered', 'read']);

export function parseInput(text, options = {}) {
  const trimmed = String(text).replace(/^\uFEFF/, '').trim();
  if (!trimmed) throw new Error('input is empty');

  const first = trimmed[0];
  if (first === '{' || first === '[') {
    const json = tryJson(trimmed);
    if (json.ok) return fromJson(json.value, options);
    // fall through to NDJSON, where each line is its own JSON document
    if (trimmed.includes('\n')) {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
      const docs = [];
      for (const [i, line] of lines.entries()) {
        const one = tryJson(line);
        if (!one.ok) throw new Error(`line ${i + 1} is not valid JSON: ${one.error}`);
        docs.push(one.value);
      }
      return fromJson(docs, options);
    }
    throw new Error(`input is not valid JSON: ${json.error}`);
  }

  // NDJSON that does not start with a brace (rare, but possible for arrays)
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1 && lines.every((l) => l.trim().startsWith('{'))) {
    const docs = lines.map((l) => JSON.parse(l));
    return fromJson(docs, options);
  }

  return fromCsv(trimmed, options);
}

function tryJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ---------------------------------------------------------------- JSON input

function fromJson(value, options) {
  const docs = Array.isArray(value) ? value : [value];
  const events = [];
  const notes = [];
  let sawWebhook = false;

  for (const doc of docs) {
    if (doc && (doc.entry || doc.object === 'whatsapp_business_account')) {
      sawWebhook = true;
      for (const event of walkWebhook(doc)) events.push(event);
    } else if (doc && Array.isArray(doc.statuses)) {
      sawWebhook = true;
      for (const status of doc.statuses) events.push(statusEvent(status, doc.metadata ?? {}, doc.business_phone));
    } else if (doc && doc.status && (doc.id || doc.recipient_id || doc.to)) {
      events.push(statusEvent(doc, {}, doc.business_phone));
    } else if (doc && (doc.from || doc.direction === 'in')) {
      events.push(inboundEvent(doc, {}, doc.business_phone));
    } else if (doc && doc.count != null) {
      events.push(aggregateEvent(doc));
    } else {
      notes.push('ignored a JSON document that is not a webhook payload or a status');
    }
  }

  if (!events.length) throw new Error('no messages or statuses found in the JSON input');
  return { format: sawWebhook ? 'webhooks' : 'json-events', events, notes };
}

function* walkWebhook(payload) {
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const meta = value.metadata ?? {};
      for (const status of value.statuses ?? []) {
        yield statusEvent(status, meta, meta.display_phone_number ?? meta.phone_number_id);
      }
      for (const message of value.messages ?? []) {
        yield inboundEvent(message, meta, meta.display_phone_number ?? meta.phone_number_id);
      }
    }
  }
}

function statusEvent(status, meta, businessPhone) {
  const pricing = status.pricing ?? {};
  const conversation = status.conversation ?? {};
  const origin = conversation.origin?.type ?? status.origin ?? null;
  return {
    kind: 'out',
    id: status.id ?? null,
    ts: parseTimestamp(status.timestamp ?? status.sent_at ?? status.created_at),
    businessPhone: normalizePhone(businessPhone ?? status.business_phone ?? status.from),
    to: normalizePhone(status.recipient_id ?? status.to ?? status.wa_id ?? status.recipient),
    status: (status.status ?? status.message_status ?? 'delivered').toLowerCase(),
    category: normalizeCategory(pricing.category ?? status.category ?? status.pricing_category ?? origin),
    pricingType: pricing.type ?? status.pricing_type ?? null,
    subtype: pricing.subtype ?? null,
    billable: typeof pricing.billable === 'boolean' ? pricing.billable : null,
    template: pricing.template_name ?? status.template_name ?? status.template ?? null,
    origin,
    count: 1,
    source: 'webhook',
  };
}

function inboundEvent(message, meta, businessPhone) {
  return {
    kind: 'in',
    id: message.id ?? null,
    ts: parseTimestamp(message.timestamp ?? message.ts ?? message.sent_at),
    businessPhone: normalizePhone(businessPhone ?? message.business_phone ?? message.to),
    from: normalizePhone(message.from ?? message.wa_id ?? message.sender),
    status: 'received',
    referral: Boolean(message.referral) || message.origin === 'referral_conversion',
    referralSource: message.referral?.source_type ?? message.referral_source ?? null,
    origin: message.origin ?? message.conversation_origin ?? null,
    count: 1,
    source: 'webhook',
  };
}

function aggregateEvent(row) {
  const when = row.month ?? row.period ?? row.ts ?? row.date ?? row.timestamp ?? null;
  const monthOnly = when != null && /^\d{4}-\d{2}$/.test(String(when).trim());
  return {
    kind: 'agg',
    id: null,
    ts: parseTimestamp(when),
    monthOnly,
    businessPhone: normalizePhone(row.businessPhone ?? row.business_phone ?? row.phone_number),
    market: row.market ?? row.country ?? row.country_code ?? row.region ?? null,
    category: normalizeCategory(row.category ?? row.pricing_category ?? row.message_category),
    pricingType: row.pricingType ?? row.pricing_type ?? null,
    template: row.template ?? row.template_name ?? null,
    count: Number(row.count ?? row.volume ?? row.messages ?? row.quantity ?? 0),
    direction: (row.direction ?? 'out').toLowerCase().startsWith('in') ? 'in' : 'out',
    source: 'usage-export',
  };
}

export function normalizeCategory(value) {
  if (!value) return null;
  const s = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'meta_business_agent' || s === 'business_agent' || s === 'mba') return 'meta_business_agent';
  if (s.startsWith('market')) return 'marketing';
  if (s.startsWith('util')) return 'utility';
  if (s.startsWith('auth')) return 'authentication';
  if (s.startsWith('serv')) return 'service';
  return s;
}

// ----------------------------------------------------------------- CSV input

const HEADER_ALIASES = {
  ts: ['timestamp', 'time', 'sentat', 'createdat', 'date', 'ts', 'datetime', 'deliveredat'],
  month: ['month', 'period', 'billingmonth', 'monthkey'],
  to: ['recipient', 'to', 'waid', 'phone', 'recipientid', 'customer', 'msisdn', 'recipientnumber', 'user'],
  from: ['from', 'sender', 'customerphone'],
  businessPhone: ['businessphone', 'phonenumber', 'business', 'sendernumber', 'fromnumber', 'displayphonenumber', 'accountphone'],
  status: ['status', 'messagestatus', 'deliverystatus'],
  id: ['messageid', 'id', 'wamid', 'gid'],
  category: ['category', 'pricingcategory', 'messagecategory', 'conversationcategory'],
  pricingType: ['pricingtype', 'type', 'pricing'],
  billable: ['billable', 'isbillable'],
  template: ['template', 'templatename', 'templateid'],
  direction: ['direction', 'dir', 'inout'],
  origin: ['origin', 'conversationorigin', 'referral'],
  count: ['count', 'volume', 'messages', 'quantity', 'delivered', 'messagecount'],
  market: ['market', 'country', 'countrycode', 'region', 'marketname'],
  subtype: ['subtype', 'pricingsubtype'],
  referralSource: ['referralsource', 'sourcetype', 'referralsourcetype'],
};

function canonHeader(name) {
  const key = String(name).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(key)) return field;
  }
  return null;
}

function fromCsv(text, options) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV input needs a header row and at least one data row');
  const header = rows[0].map(canonHeader);
  if (header.every((field) => field === null)) {
    throw new Error(`CSV header is not recognised (${rows[0].join(', ')}): expected columns such as `
      + 'timestamp, recipient, status, category - or market, category, count for a usage export');
  }
  const has = (field) => header.includes(field);
  const aggregate = has('count') && has('category') && (has('market') || !has('status'));
  const records = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ''));

  const events = [];
  const notes = [];
  for (const [i, row] of records.entries()) {
    const rec = {};
    header.forEach((field, idx) => {
      if (field) rec[field] = (row[idx] ?? '').trim();
    });
    if (aggregate) {
      const event = aggregateEvent(rec);
      if (!event.count) {
        notes.push(`row ${i + 2} has no count, skipped`);
        continue;
      }
      events.push(event);
      continue;
    }
    const direction = (rec.direction ?? 'out').toLowerCase();
    if (direction.startsWith('in')) {
      events.push({
        kind: 'in',
        id: rec.id ?? null,
        ts: parseTimestamp(rec.ts),
        businessPhone: normalizePhone(rec.businessPhone),
        from: normalizePhone(rec.from ?? rec.to),
        status: 'received',
        referral: /referral|ctwa|ad/i.test(rec.origin ?? ''),
        referralSource: rec.referralSource ? String(rec.referralSource).toLowerCase() : null,
        origin: rec.origin ?? null,
        count: 1,
        source: 'log',
      });
      continue;
    }
    events.push({
      kind: 'out',
      id: rec.id ?? null,
      ts: parseTimestamp(rec.ts),
      businessPhone: normalizePhone(rec.businessPhone),
      to: normalizePhone(rec.to),
      status: (rec.status ?? 'delivered').toLowerCase(),
      category: normalizeCategory(rec.category),
      pricingType: rec.pricingType ?? null,
      subtype: rec.subtype ?? null,
      billable: rec.billable == null || rec.billable === '' ? null : /^(true|1|yes)$/i.test(rec.billable),
      template: rec.template || null,
      origin: rec.origin || null,
      count: 1,
      source: 'log',
    });
  }

  if (!events.length) throw new Error('no usable rows found in the CSV input');
  return { format: aggregate ? 'usage-export' : 'message-log', events, notes };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/\r\n/g, '\n');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] ?? '').trim() !== '');
}

export { STATUS_RANK };
