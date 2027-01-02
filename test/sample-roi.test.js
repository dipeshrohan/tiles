// The sample site's ROI report (#654, js/lib/sample-roi.ts) against the API's: test/fixtures/sample-roi.json
// holds reports on the small site of sample-performance.json, and the API must give the same, its Markdown and
// its digest to the letter (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-roi.test.js, then npm run format.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dumps, entered, fixed, float, isoformat } from '../js/lib/python-text.ts';
import { roiOf } from '../js/lib/sample-roi.ts';
import { clockOf } from '../js/lib/sample-site.ts';
import { sha256 } from '../js/lib/sha256.ts';

const { site } = JSON.parse(readFileSync(new URL('./fixtures/sample-performance.json', import.meta.url), 'utf8'));
const file = new URL('./fixtures/sample-roi.json', import.meta.url);
const START = Date.parse('2026-03-01T00:00:00Z');
const iso = (hours) => new Date(START + hours * 3_600_000).toISOString();
const ask = (times, more = {}) => ({
  ...Object.fromEntries(
    ['baseline_start', 'baseline_end', 'pilot_start', 'pilot_end'].map((k, i) => [k, iso(times[i])]),
  ),
  ...{ horizon_hours: 72, codes: [], hours_per_stop: null, hours_source: null, cost_per_hour: null },
  ...{ cost_per_scrap: null, currency: null, baseline_parts: null, pilot_parts: null },
  ...more,
});
// A stop at the very end of a baseline, which the pilot starts with.
const stop = site.events.find(
  (e) => e.kind === 'downtime' && Date.parse(e.at) > START + 500 * 3_600_000 && e.code === 'E1',
);
const boundary = (Date.parse(stop.at) - START) / 3_600_000;
const given = (q) => {
  const events = site.events.map((e) => ({ ...e, at: Date.parse(e.at) }));
  const warnings = [...site.warnings]
    .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
    .map((w) => ({ ...w, detector_id: w.detector }));
  try {
    return { gives: roiOf({ ...site, events, warnings, clock: clockOf('Europe/Berlin') }, q) };
  } catch (e) {
    if (!e.params) throw e;
    return { refused: { code: e.code, field: e.params.field } };
  }
};
// As many parts in the pilot as keep its rate of stops at the baseline's, of 40,000 parts.
const { baseline, pilot } = given(ask([0, 480, 480, 960])).gives.periods;
const stops = (period) => period.by_asset.reduce((sum, a) => sum + a.downtime, 0);
const sameRate = (40_000 * stops(pilot)) / stops(baseline);
const QUESTIONS = [
  ask([0, 480, 480, 960]),
  ask([0, 480, 500, 960], {
    ...{ horizon_hours: 336, codes: ['E1', 'Ü 3'], hours_per_stop: 0.75, hours_source: 'MES  export\t| März' },
    ...{ cost_per_hour: 3100, cost_per_scrap: 48.5, currency: 'EUR' },
  }),
  ask([0, 480, 480, 960], { baseline_parts: 40_000, pilot_parts: 41_500.5, cost_per_scrap: 0.00005 }),
  ask([0, 480, 480, 960], { baseline_parts: 40_000, hours_per_stop: 720, cost_per_hour: 1e16 }), // one volume: a day
  ask([0, boundary, boundary, 960], { horizon_hours: 1, hours_per_stop: 2, cost_per_hour: 0 }),
  ask([0, 480, 964, 965], { codes: ['none'], cost_per_hour: 5 }), // nothing in either
  ask([0, 480, 480, 960], { hours_per_stop: 0.125, cost_per_hour: 1250, cost_per_scrap: 0.4, currency: 'EUR' }),
  // A change that rounds to zero, from below and from above: no sign.
  ...[1.002, 0.998].map((by) => ask([0, 480, 480, 960], { baseline_parts: 40_000, pilot_parts: sameRate * by })),
  ask([-400, -200, -100, 0]),
  ask([0, 480, 400, 960]),
  ask([480, 480, 480, 960]),
  ask([0, 480, 960, 480]),
  ask([0, 480, 480, 960], { hours_per_stop: 721 }),
];

test('the sample’s ROI report is the API’s, its document and digest to the letter', () => {
  const answers = QUESTIONS.map((q) => ({ asks: q, ...given(q) }));
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, `${JSON.stringify({ answers }, null, 2)}\n`);
  assert.deepEqual(JSON.parse(JSON.stringify({ answers })), JSON.parse(readFileSync(file, 'utf8')));
  const [plain, full] = answers.map((a) => a.gives);
  assert.ok(plain.by_model.length > 1 && plain.by_machine.length > 2 && full.avoided.cost !== null);
  assert.match(full.markdown, /0\.75 h per stop \(MES export \| März\)/);
  // What was entered is there whole, so that the sums can be made again (#701).
  assert.ok(
    answers.some((a) =>
      a.gives?.markdown.includes('downtime hours x 1,250 EUR per hour, plus scrap events x 0.4 EUR each.'),
    ),
  );
  assert.match(full.markdown, /scrap events x 48\.5 EUR each/);
  assert.ok(answers.every((a) => !/-0(\.0+)?(?![\d.])/.test(a.gives?.markdown.replace(/\d{4}-\d\d-\d\d/g, '') ?? '')));
  assert.equal(answers.filter((a) => /^\| Unplanned stops .* \| 0% \|$/m.test(a.gives?.markdown ?? '')).length, 2);
  assert.equal(answers.filter((a) => a.refused).length, 4);
});

test('more events in a period than the API reads are refused', () => {
  const events = Array.from({ length: 20_001 }, () => ({
    ...{ at: START, asset: 'M-9', kind: 'scrap', code: 'E', signal_tag: 's' },
  }));
  const clock = clockOf('Europe/Berlin');
  for (const kind of ['scrap', 'downtime']) {
    const all = events.map((e) => ({ ...e, kind }));
    assert.throws(
      () => roiOf({ ...site, warnings: [], events: all, clock }, ask([0, 480, 480, 960])),
      (e) => e.code === 'roi.too_many' && e.params.limit === 20_000,
    );
  }
});

test('numbers, times and JSON are written as Python writes them', () => {
  // Each from Python: f"{v:z,.{d}f}", f"{v:,}" less its ".0", repr(v), isoformat() and json.dumps.
  for (const [v, d, said] of [
    [0.5, 0, '0'],
    [1.5, 0, '2'],
    [2.5, 0, '2'],
    [-0.4, 0, '0'],
    [-0.04, 1, '0.0'],
    [-0.06, 1, '-0.1'],
    [0.25, 1, '0.2'],
    [0.35, 1, '0.3'],
    [-1234567.125, 2, '-1,234,567.12'],
    [999.5, 0, '1,000'],
    [1e21, 0, '1,000,000,000,000,000,000,000'],
  ])
    assert.equal(fixed(v, d), said, `${v}`);
  assert.deepEqual([0, 18.5, 0.4, 0.004, 1250, 1234567.25, 1e-5, 1e15, 1e16].map(entered), [
    ...['0', '18.5', '0.4', '0.004', '1,250', '1,234,567.25', '1e-05', '1,000,000,000,000,000', '1e+16'],
  ]);
  assert.deepEqual([0, 8, 0.1, 1e-4, 1e-5, 1.5e-7, 1e15, 1e16, 1.25e21].map(float), [
    ...['0.0', '8.0', '0.1', '0.0001', '1e-05', '1.5e-07', '1000000000000000.0', '1e+16', '1.25e+21'],
  ]);
  assert.equal(isoformat(Date.parse('2026-03-01T00:00:00.050Z')), '2026-03-01T00:00:00.050000+00:00');
  assert.equal(
    dumps({ b: 1, a: [null, 'Ü"\n\u007f😀'], f: 1 }, ['f']),
    String.raw`{"a":[null,"\u00dc\"\n\u007f\ud83d\ude00"],"b":1,"f":1.0}`,
  );
});

test('the digest is SHA-256', () => {
  for (const text of ['', 'abc', 'Ü😀', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'long '.repeat(40_000)])
    assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'));
});
