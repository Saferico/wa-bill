// What changed between two months, and how much of it was volume rather than
// price. A single month cannot answer "why did my bill jump".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billOf, agg } from './helpers.js';
import { compareBills } from '../src/compare.js';

test('more messages at the same rate is a volume change', () => {
  const before = billOf([agg('EG', 'marketing', 10000, '2026-10')]);
  const after = billOf([agg('EG', 'marketing', 20000, '2026-11')]);
  const cmp = compareBills(after, before);
  assert.equal(cmp.deltaMicros, 10000 * 64400);
  assert.equal(cmp.effects.volumeMicros, 10000 * 64400);
  assert.equal(cmp.effects.rateMicros, 0);
  assert.equal(cmp.effects.otherMicros, 0);
  assert.equal(cmp.lines[0].kind, 'volume');
});

test('the same volume on a new rate card is a rate change', () => {
  const before = billOf([agg('IN', 'marketing', 10000, '2026-12')]);
  const after = billOf([agg('IN', 'marketing', 10000, '2027-01')]);
  const cmp = compareBills(after, before);
  assert.equal(cmp.deltaMicros, 10000 * (9000 - 11800));
  assert.equal(cmp.effects.rateMicros, 10000 * (9000 - 11800));
  assert.equal(cmp.effects.volumeMicros, 0);
  assert.equal(cmp.lines[0].kind, 'rate');
});

test('a market that only appears in the new month is a mix change', () => {
  const before = billOf([agg('EG', 'marketing', 10000, '2026-10')]);
  const after = billOf([agg('EG', 'marketing', 10000, '2026-11'), agg('QA', 'marketing', 1000, '2026-11')]);
  const cmp = compareBills(after, before);
  const qatar = cmp.lines.find((row) => row.market === 'Qatar');
  assert.equal(qatar.kind, 'new');
  assert.equal(qatar.volumeEffectMicros, 0);
  assert.equal(qatar.rateEffectMicros, 0);
  assert.equal(cmp.effects.otherMicros, 1000 * 34100);
});

test('volume and rate effects add up to the change', () => {
  const before = billOf([agg('EG', 'marketing', 10000, '2026-10'), agg('EG', 'utility', 5000, '2026-10')]);
  const after = billOf([agg('EG', 'marketing', 15000, '2026-11'), agg('EG', 'utility', 2000, '2026-11'), agg('SA', 'utility', 4000, '2026-11')]);
  const cmp = compareBills(after, before);
  assert.equal(cmp.effects.volumeMicros + cmp.effects.rateMicros + cmp.effects.otherMicros, cmp.deltaMicros);
  assert.equal(cmp.deltaMicros, after.totals.costMicros - before.totals.costMicros);
});

test('templates are ranked by how much they moved', () => {
  const before = billOf([agg('EG', 'marketing', 10000, '2026-10', { template: 'promo' })]);
  const after = billOf([
    agg('EG', 'marketing', 12000, '2026-11', { template: 'promo' }),
    agg('EG', 'marketing', 3000, '2026-11', { template: 'black_friday' }),
  ]);
  const cmp = compareBills(after, before);
  assert.equal(cmp.templates[0].template, 'black_friday');
  assert.equal(cmp.templates[0].deltaMicros, 3000 * 64400);
  assert.equal(cmp.templates.find((t) => t.template === 'promo').deltaMicros, 2000 * 64400);
});

test('two identical months have no movers', () => {
  const before = billOf([agg('EG', 'marketing', 10000, '2026-10')]);
  const after = billOf([agg('EG', 'marketing', 10000, '2026-11')]);
  const cmp = compareBills(after, before);
  assert.equal(cmp.deltaMicros, 0);
  assert.equal(cmp.lines.filter((row) => row.deltaMicros !== 0).length, 0);
  assert.equal(cmp.templates.length, 0);
});
