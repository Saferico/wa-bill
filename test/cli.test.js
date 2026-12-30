import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../src/cli.js';

const BIN = fileURLToPath(new URL('../bin/wa-bill.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/october.ndjson', import.meta.url));
const USAGE = fileURLToPath(new URL('../examples/october-usage.csv', import.meta.url));

function call(argv) {
  let stdout = '';
  let stderr = '';
  const code = run(argv, { stdout: (s) => { stdout += s; }, stderr: (s) => { stderr += s; } });
  return { code, stdout, stderr };
}

test('--help explains the command', () => {
  const { code, stdout } = call(['--help']);
  assert.equal(code, 0);
  assert.match(stdout, /Usage/);
  assert.match(stdout, /--rates/);
});

test('--version prints the package version', () => {
  const { code, stdout } = call(['--version']);
  assert.equal(code, 0);
  assert.match(stdout, /^\d+\.\d+\.\d+/);
});

test('the text report has a total, a ledger and advice', () => {
  const { code, stdout } = call([FIXTURE]);
  assert.equal(code, 0);
  assert.match(stdout, /TOTAL BILL\s+\$1\.95/);
  assert.match(stdout, /BILL LINE BY LINE/);
  assert.match(stdout, /Marketing - Egypt/);
  assert.match(stdout, /WHAT TO CHANGE/);
  assert.match(stdout, /developers\.facebook\.com\/docs\/whatsapp\/pricing/);
});

test('--json is valid JSON with the same total', () => {
  const { code, stdout } = call([FIXTURE, '--json']);
  assert.equal(code, 0);
  const data = JSON.parse(stdout);
  assert.equal(data.tool, 'wa-bill');
  assert.equal(data.totals.costMicros, 1948400);
  assert.equal(data.totals.cost, 1.9484);
  assert.equal(data.lines.length, 12);
  assert.equal(data.findings.length > 0, true);
  assert.equal(data.rates.effectiveFrom, '2026-10-01');
});

test('--out writes the report to a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-'));
  const target = join(dir, 'bill.txt');
  const { code, stderr } = call([FIXTURE, '--out', target]);
  assert.equal(code, 0);
  assert.match(stderr, /wrote/);
  assert.match(readFileSync(target, 'utf8'), /TOTAL/);
});

test('a custom rate file changes the bill', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-bill-'));
  const ratesPath = join(dir, 'rates.json');
  const rates = JSON.parse(readFileSync(new URL('../data/rates.json', import.meta.url), 'utf8'));
  rates.markets.Egypt.rates.marketing = 0.1;
  writeFileSync(ratesPath, JSON.stringify(rates));
  const { stdout } = call([FIXTURE, '--rates', ratesPath, '--json']);
  const data = JSON.parse(stdout);
  const egypt = data.lines.find((l) => l.category === 'marketing' && l.market === 'Egypt' && l.reason === 'charged');
  assert.equal(egypt.rateMicros, 100000);
  assert.equal(egypt.costMicros, 11 * 100000);
});

test('bad arguments exit with a usage error, bad files exit with a failure', () => {
  assert.equal(call(['--month', '2026-1']).code, 2);
  assert.equal(call(['--home-market', 'EGY']).code, 2);
  assert.equal(call(['--nope']).code, 2);
  assert.equal(call(['/no/such/file.json']).code, 1);
});

test('a missing rate file is a clear failure, not a stack trace', () => {
  const { code, stderr } = call([FIXTURE, '--rates', '/no/such/rates.json']);
  assert.equal(code, 1);
  assert.match(stderr, /cannot read rate file/);
});

test('input can be piped on stdin', () => {
  const input = readFileSync(FIXTURE, 'utf8');
  const result = spawnSync(process.execPath, [BIN, '--json'], { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).totals.costMicros, 1948400);
});

test('the usage-export example produces the bill quoted in the README', () => {
  const { code, stdout } = call([USAGE, '--json']);
  assert.equal(code, 0);
  const data = JSON.parse(stdout);
  assert.equal(data.totals.costMicros, 1915070000);
  assert.equal(data.totals.delivered, 50000);
  assert.equal(data.totals.charged, 49000);
  assert.equal(data.totals.free, 1000);
  assert.equal(data.totals.inbound, 61480);
  assert.equal(data.period.monthOnly, true);
  const reclass = data.findings.find((f) => f.id === 'reclassify:order_dispatched');
  assert.equal(reclass.savingMicros, 255360000);
  assert.equal(data.projection.nextMonthCostWithFixesMicros, 1659710000);
});

test('a cart reminder is not suggested as utility, because Meta prices it as marketing', () => {
  const { stdout } = call([USAGE, '--json']);
  const data = JSON.parse(stdout);
  assert.equal(data.findings.some((f) => f.template === 'cart_reminder'), false);
});
