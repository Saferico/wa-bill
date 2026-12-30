import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInput } from '../src/parse.js';

const status = (over = {}) => ({
  id: 'wamid.1',
  status: 'delivered',
  timestamp: '1760000000',
  recipient_id: '201234567890',
  conversation: { id: 'c1', origin: { type: 'marketing' } },
  pricing: { billable: true, pricing_model: 'PMP', type: 'regular', category: 'marketing' },
  ...over,
});

const webhook = (value) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '201000000001', phone_number_id: 'PN' }, ...value } }] }],
});

test('a single webhook payload parses into statuses and inbound messages', () => {
  const payload = webhook({
    statuses: [status()],
    messages: [{ from: '201234567890', id: 'wamid.2', timestamp: '1760000100', type: 'text', text: { body: 'hi' } }],
  });
  const { format, events } = parseInput(JSON.stringify(payload));
  assert.equal(format, 'webhooks');
  assert.equal(events.length, 2);
  const out = events.find((e) => e.kind === 'out');
  assert.equal(out.category, 'marketing');
  assert.equal(out.to, '201234567890');
  assert.equal(out.businessPhone, '201000000001');
  assert.equal(out.billable, true);
  const inbound = events.find((e) => e.kind === 'in');
  assert.equal(inbound.from, '201234567890');
  assert.equal(inbound.referral, false);
});

test('an array of webhook payloads parses', () => {
  const { events } = parseInput(JSON.stringify([webhook({ statuses: [status({ id: 'a' })] }), webhook({ statuses: [status({ id: 'b' })] })]));
  assert.equal(events.length, 2);
});

test('NDJSON with one payload per line parses', () => {
  const text = [webhook({ statuses: [status({ id: 'a' })] }), webhook({ statuses: [status({ id: 'b' })] })].map((d) => JSON.stringify(d)).join('\n');
  const { format, events } = parseInput(text);
  assert.equal(format, 'webhooks');
  assert.equal(events.length, 2);
});

test('a plain array of status objects parses', () => {
  const { events } = parseInput(JSON.stringify([status({ id: 'a' }), status({ id: 'b' })]));
  assert.equal(events.length, 2);
});

test('a per-message CSV log parses, including quoted fields', () => {
  const csv = [
    'timestamp,recipient,status,category,message_id,pricing_type,business_phone,template,direction',
    '1760000000,201234567890,delivered,marketing,w1,regular,201000000001,"promo, autumn",out',
    '1760000060,966501234567,delivered,utility,w2,regular,201000000001,order_confirmed,out',
    '1760000120,201234567890,received,,w3,,201000000001,,in',
  ].join('\n');
  const { format, events } = parseInput(csv);
  assert.equal(format, 'message-log');
  assert.equal(events.length, 3);
  assert.equal(events[0].template, 'promo, autumn');
  assert.equal(events[0].category, 'marketing');
  assert.equal(events[1].to, '966501234567');
  assert.equal(events[2].kind, 'in');
});

test('a usage export with counts parses as aggregate rows', () => {
  const csv = [
    'month,category,market,count,template,business_phone,direction',
    '2026-10,marketing,EG,18400,promo,+201000000001,out',
    '2026-10,,EG,52000,,+201000000001,in',
  ].join('\n');
  const { format, events } = parseInput(csv);
  assert.equal(format, 'usage-export');
  assert.equal(events[0].kind, 'agg');
  assert.equal(events[0].count, 18400);
  assert.equal(events[0].market, 'EG');
  assert.equal(events[1].direction, 'in');
});

test('empty and malformed input fail loudly', () => {
  assert.throws(() => parseInput(''), /empty/);
  assert.throws(() => parseInput('{not json'), /not valid JSON/);
  assert.throws(() => parseInput('{"hello":"world"}'), /no messages or statuses/);
  assert.throws(() => parseInput('a,b\n1,2'), /header is not recognised/);
});
