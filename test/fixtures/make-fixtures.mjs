// Generates october.ndjson, the fixture the tests assert against.
// Run by hand (`node test/fixtures/make-fixtures.mjs`), not by the test suite:
// the tests read the committed file, so the expected bill stays a fixed target.
//
// The fixture is a month of webhook payloads for business number +201000000001,
// October 2026, and it covers: inbound messages, all four categories, three
// markets, the 1,000 free service messages, an ad window that expires, a
// message that fails, a message that is only ever "sent", and the same message
// arriving three times as sent/delivered/read.

import { writeFileSync } from 'node:fs';

const BP = '201000000001';
const BASE = Date.UTC(2026, 9, 5, 9, 0, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;

const docs = [];
let seq = 0;
const nextId = () => `wamid.FIXTURE${String(++seq).padStart(6, '0')}`;

function webhook(value) {
  docs.push({
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_FIXTURE',
      changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: BP, phone_number_id: 'PN_FIXTURE' }, ...value } }],
    }],
  });
}

function out({ to, category, template, ts, status = 'delivered', id = nextId(), pricingType = 'regular', billable = true, subtype = null }) {
  webhook({
    statuses: [{
      id,
      status,
      timestamp: String(Math.floor(ts / 1000)),
      recipient_id: to,
      conversation: { id: `conv_${to}`, origin: { type: category } },
      pricing: { billable, pricing_model: 'PMP', type: pricingType, category, ...(subtype ? { subtype } : {}), ...(template ? { template_name: template } : {}) },
    }],
  });
  return id;
}

function inbound({ from, ts, referral = null }) {
  webhook({
    messages: [{
      from,
      id: nextId(),
      timestamp: String(Math.floor(ts / 1000)),
      type: 'text',
      text: { body: 'hello' },
      ...(referral ? { referral: { source_type: 'ad', source_id: '120210000000000', ctwa_clid: 'fixture' } } : {}),
    }],
  });
}

const EG = ['201234567890', '201001112223', '201005556667', '201009998887', '201002223334'];
const SA = ['966501234567', '966502345678', '966503456789', '966504567890'];
const AE = ['971501234567', '971502345678'];

// --- 11 inbound messages: never charged -------------------------------------
let i = 0;
for (const to of [...EG.slice(0, 5), ...SA, ...AE]) {
  inbound({ from: to, ts: BASE + i * 60_000 });
  i += 1;
}
// that is 5 + 4 + 2 = 11

// --- marketing: Egypt 10, Saudi 10, UAE 5, US 2, Dominican Republic 1 --------
for (let n = 0; n < 10; n += 1) {
  const id = out({ to: EG[0], category: 'marketing', template: 'promo_black_friday', ts: BASE + HOUR + n * 60_000 });
  if (n === 0) {
    // the same message delivered, then read: it must count once
    out({ to: EG[0], category: 'marketing', template: 'promo_black_friday', ts: BASE + HOUR + 30_000, status: 'sent', id });
    out({ to: EG[0], category: 'marketing', template: 'promo_black_friday', ts: BASE + HOUR + 90_000, status: 'read', id });
  }
}
for (let n = 0; n < 10; n += 1) out({ to: SA[0], category: 'marketing', template: 'promo_black_friday', ts: BASE + 2 * HOUR + n * 60_000 });
for (let n = 0; n < 5; n += 1) out({ to: AE[0], category: 'marketing', template: 'promo_black_friday', ts: BASE + 3 * HOUR + n * 60_000 });
for (let n = 0; n < 2; n += 1) out({ to: '14155550100', category: 'marketing', template: 'promo_black_friday', ts: BASE + 4 * HOUR + n * 60_000 });
out({ to: '18095550100', category: 'marketing', template: 'promo_black_friday', ts: BASE + 4 * HOUR + 30 * 60_000 });

// --- utility inside a customer window: charged from 1 Oct 2026 --------------
inbound({ from: EG[1], ts: BASE + 5 * HOUR });
for (let n = 0; n < 20; n += 1) {
  out({ to: EG[1], category: 'utility', template: 'order_confirmed', ts: BASE + 5 * HOUR + 600_000 + n * 60_000 });
}

// --- authentication ---------------------------------------------------------
for (let n = 0; n < 40; n += 1) out({ to: EG[2], category: 'authentication', template: 'otp_login', ts: BASE + 6 * HOUR + n * 60_000 });

// --- service: 1,010 messages, so 1,000 are free and 10 are charged ----------
for (let n = 0; n < 1010; n += 1) {
  const free = n < 1000;
  out({
    to: EG[3],
    category: 'service',
    ts: BASE + 7 * HOUR + n * 30_000,
    billable: !free,
    pricingType: free ? 'free_customer_service' : 'regular',
    subtype: free ? 'free_tier' : null,
  });
}

// --- an ad window: 6 free messages, then one after it expires ---------------
const AD_USER = '201009998887';
const adStart = BASE + 20 * HOUR;
inbound({ from: AD_USER, ts: adStart, referral: { source_type: 'ad' } });
out({ to: AD_USER, category: 'marketing', template: 'ad_carousel', ts: adStart + HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'service', ts: adStart + 2 * HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'utility', template: 'order_confirmed', ts: adStart + 3 * HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'service', ts: adStart + 4 * HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'marketing', template: 'ad_carousel', ts: adStart + 5 * HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'marketing', template: 'ad_carousel', ts: adStart + 6 * HOUR, billable: false, pricingType: 'referral_conversion' });
out({ to: AD_USER, category: 'marketing', template: 'ad_carousel', ts: adStart + 8 * DAY });

// --- never delivered --------------------------------------------------------
out({ to: EG[4], category: 'marketing', template: 'promo_black_friday', ts: BASE + 9 * HOUR, status: 'failed', billable: false });
out({ to: EG[4], category: 'marketing', template: 'promo_black_friday', ts: BASE + 9 * HOUR + 60_000, status: 'sent', billable: false });

docs.sort((a, b) => {
  const ta = Number((a.entry[0].changes[0].value.statuses ?? a.entry[0].changes[0].value.messages)[0].timestamp);
  const tb = Number((b.entry[0].changes[0].value.statuses ?? b.entry[0].changes[0].value.messages)[0].timestamp);
  return ta - tb;
});

const path = new URL('./october.ndjson', import.meta.url);
writeFileSync(path, `${docs.map((d) => JSON.stringify(d)).join('\n')}\n`);
console.log(`wrote ${docs.length} webhook payloads to ${path.pathname}`);
