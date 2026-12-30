// Two months side by side: what moved the bill, and how much of the move is
// volume rather than price.
//
// "My bill jumped" is the question this tool exists to answer, and one month
// on its own cannot answer it. Every delta here is split into the part that
// came from sending more or fewer messages, the part that came from a rate
// change, and the rest, which is the mix moving between categories or markets.

export function compareBills(current, previous) {
  const total = current.totals.costMicros - previous.totals.costMicros;
  const categories = rollUp(current.byCategory, previous.byCategory, 'category');
  const markets = rollUp(current.byMarket, previous.byMarket, 'market');
  const templates = templateMovers(current.byTemplate, previous.byTemplate);
  const lines = lineMovers(current.lines, previous.lines);

  return {
    previous: {
      period: previous.period,
      delivered: previous.totals.delivered,
      charged: previous.totals.charged,
      costMicros: previous.totals.costMicros,
    },
    current: {
      period: current.period,
      delivered: current.totals.delivered,
      charged: current.totals.charged,
      costMicros: current.totals.costMicros,
    },
    deltaMicros: total,
    deltaDelivered: current.totals.delivered - previous.totals.delivered,
    deltaCharged: current.totals.charged - previous.totals.charged,
    categories,
    markets,
    templates,
    lines,
    effects: sumEffects(lines),
  };
}

function rollUp(current, previous, key) {
  const names = new Set([...current.map((r) => r[key]), ...previous.map((r) => r[key])]);
  const rows = [];
  for (const name of names) {
    const now = current.find((r) => r[key] === name) ?? { delivered: 0, charged: 0, free: 0, costMicros: 0 };
    const before = previous.find((r) => r[key] === name) ?? { delivered: 0, charged: 0, free: 0, costMicros: 0 };
    rows.push({
      [key]: name,
      previousMicros: before.costMicros,
      currentMicros: now.costMicros,
      deltaMicros: now.costMicros - before.costMicros,
      previousDelivered: before.delivered,
      currentDelivered: now.delivered,
      deltaDelivered: now.delivered - before.delivered,
      previousCharged: before.charged,
      currentCharged: now.charged,
    });
  }
  return rows.sort((a, b) => Math.abs(b.deltaMicros) - Math.abs(a.deltaMicros));
}

function templateMovers(current, previous) {
  const names = new Set([...current.map((t) => `${t.category}|${t.template}`), ...previous.map((t) => `${t.category}|${t.template}`)]);
  const rows = [];
  for (const name of names) {
    const now = current.find((t) => `${t.category}|${t.template}` === name);
    const before = previous.find((t) => `${t.category}|${t.template}` === name);
    const [category, template] = name.split('|');
    rows.push({
      category,
      template,
      previousMicros: before?.costMicros ?? 0,
      currentMicros: now?.costMicros ?? 0,
      deltaMicros: (now?.costMicros ?? 0) - (before?.costMicros ?? 0),
      previousCharged: before?.charged ?? 0,
      currentCharged: now?.charged ?? 0,
    });
  }
  return rows.filter((r) => r.deltaMicros !== 0).sort((a, b) => Math.abs(b.deltaMicros) - Math.abs(a.deltaMicros));
}

// One row per category-market, split into volume and rate effects. A line that
// only exists in one month is "new" or "gone" rather than a rate change.
function lineMovers(current, previous) {
  const keyOf = (line) => `${line.category}|${line.market}`;
  const now = new Map();
  const before = new Map();
  for (const line of current) {
    if (line.reason !== 'charged') continue;
    const key = keyOf(line);
    const row = now.get(key) ?? { category: line.category, market: line.market, charged: 0, costMicros: 0 };
    row.charged += line.charged;
    row.costMicros += line.costMicros;
    now.set(key, row);
  }
  for (const line of previous) {
    if (line.reason !== 'charged') continue;
    const key = keyOf(line);
    const row = before.get(key) ?? { category: line.category, market: line.market, charged: 0, costMicros: 0 };
    row.charged += line.charged;
    row.costMicros += line.costMicros;
    before.set(key, row);
  }

  const keys = new Set([...now.keys(), ...before.keys()]);
  const rows = [];
  for (const key of keys) {
    const a = before.get(key) ?? { category: key.split('|')[0], market: key.split('|')[1], charged: 0, costMicros: 0 };
    const b = now.get(key) ?? { category: key.split('|')[0], market: key.split('|')[1], charged: 0, costMicros: 0 };
    const previousRate = a.charged ? a.costMicros / a.charged : 0;
    const currentRate = b.charged ? b.costMicros / b.charged : 0;
    const delta = b.costMicros - a.costMicros;
    let kind = 'volume';
    if (a.charged === 0 && b.charged > 0) kind = 'new';
    else if (b.charged === 0 && a.charged > 0) kind = 'gone';
    // A line that only exists in one month is a mix change, not a price
    // change: it has no previous rate to compare against.
    const comparable = kind !== 'new' && kind !== 'gone';
    const volumeEffect = comparable ? Math.round((b.charged - a.charged) * previousRate) : 0;
    const rateEffect = comparable ? Math.round(b.charged * (currentRate - previousRate)) : 0;
    if (comparable && Math.abs(rateEffect) > Math.abs(volumeEffect)) kind = 'rate';
    rows.push({
      category: b.category,
      market: b.market,
      kind,
      previousCharged: a.charged,
      currentCharged: b.charged,
      previousMicros: a.costMicros,
      currentMicros: b.costMicros,
      deltaMicros: delta,
      volumeEffectMicros: volumeEffect,
      rateEffectMicros: rateEffect,
      previousRateMicros: previousRate ? Math.round(previousRate) : 0,
      currentRateMicros: currentRate ? Math.round(currentRate) : 0,
    });
  }
  return rows.sort((a, b) => Math.abs(b.deltaMicros) - Math.abs(a.deltaMicros));
}

function sumEffects(lines) {
  const volume = lines.reduce((sum, row) => sum + row.volumeEffectMicros, 0);
  const rate = lines.reduce((sum, row) => sum + row.rateEffectMicros, 0);
  const total = lines.reduce((sum, row) => sum + row.deltaMicros, 0);
  return {
    volumeMicros: volume,
    rateMicros: rate,
    // Whatever the two named effects do not explain: the mix moving between
    // markets or categories, and free messages changing.
    otherMicros: total - volume - rate,
    totalMicros: total,
  };
}
