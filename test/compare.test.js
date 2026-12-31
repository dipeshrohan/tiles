import { setTimeZone } from '../js/lib/format.ts';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { align, bucketMeans, bucketsFor, offsetLabel, otherRange, overlap, summarise } from '../js/lib/compare.ts';
import { addCatalogue, setLocale } from '../js/lib/i18n.ts';
import { almostNone, busyDay, compareFromQuery, compareQuery, summaryText } from '../js/views/explorer.ts';

const H = 3_600_000;
const D = 24 * H;
const T0 = Date.parse('2026-09-07T00:00:00Z'); // a Monday

test('the range compared is as long, starting earlier: just before, a day, a week, or a chosen start', () => {
  const r = { from: T0, to: T0 + 6 * H };
  assert.deepEqual(otherRange(r, 'before'), { from: T0 - 6 * H, to: T0 });
  assert.deepEqual(otherRange(r, 'day'), { from: T0 - D, to: T0 - D + 6 * H });
  assert.deepEqual(otherRange(r, 'week'), { from: T0 - 7 * D, to: T0 - 7 * D + 6 * H });
  assert.deepEqual(otherRange(r, 'custom', T0 - 3 * D), { from: T0 - 3 * D, to: T0 - 3 * D + 6 * H });
  assert.deepEqual(otherRange(r, 'custom'), otherRange(r, 'before')); // no start chosen yet
  // A month against a week earlier: they share three weeks.
  const month = { from: T0, to: T0 + 30 * D };
  assert.ok(overlap(month, otherRange(month, 'week')));
  assert.ok(!overlap(r, otherRange(r, 'week')));
  assert.ok(!overlap(r, otherRange(r, 'before'))); // touching is not sharing
});

test('readings become bucket means; a bucket with none is a gap', () => {
  const span = { from: 0, to: 40 };
  assert.deepEqual(
    bucketMeans(
      [
        { t: 1, v: 2 },
        { t: 3, v: 4 },
        { t: 25, v: 9 },
        { t: 40, v: 99 }, // `to` is excluded
        { t: -1, v: 99 },
      ],
      span,
      4,
    ),
    [3, null, 9, null],
  );
});

test('two ranges are shift-aligned: last week’s hour 2 lies under this week’s hour 2', () => {
  const now = { from: T0, to: T0 + 4 * H };
  const then = otherRange(now, 'week');
  const readings = (span, values) => values.map((v, i) => ({ t: span.from + i * H + 1000, v }));
  const x = align(
    readings(then, [10, 11, 12, 13]),
    then,
    readings(
      now,
      [10, 12, 15, null].filter((v) => v !== null),
    ),
    now,
    4,
  );
  assert.deepEqual(x.a, [10, 11, 12, 13]);
  assert.deepEqual(x.b, [10, 12, 15, null]);
  assert.deepEqual(x.diff, [0, 1, 3, null]);
  assert.equal(x.width, H);
  const s = summarise(x);
  assert.equal(s.shared, 3); // the last hour has no reading this week: left out of both means
  assert.equal(s.meanA, 11);
  assert.equal(s.meanB, (10 + 12 + 15) / 3);
  assert.ok(Math.abs(s.diff - (37 / 3 - 11)) < 1e-9);
  assert.ok(Math.abs(s.pct - ((37 / 3 - 11) / 11) * 100) < 1e-9);
  assert.deepEqual(summarise(align([], now, [], now, 4)), {
    meanA: null,
    meanB: null,
    diff: null,
    pct: null,
    shared: 0,
  });
});

test('the shared axis reads as time since each range began', () => {
  assert.equal(offsetLabel(0), '+0 min');
  assert.equal(offsetLabel(45 * 60_000), '+45 min');
  assert.equal(offsetLabel(2.5 * H), '+2 h 30 min');
  assert.equal(offsetLabel(3 * H), '+3 h');
  assert.equal(offsetLabel(3 * D), '+3 days');
  assert.equal(offsetLabel(3 * D + 5 * H), '+3 days 5 h');
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  setLocale('de');
  assert.equal(offsetLabel(3 * D + 5 * H), '+3 Tage 5 h');
  setLocale('en');
});

test('the comparison is in the address, and read back from it', () => {
  const ranges = {
    mode: 'ranges',
    signal: 's1',
    against: 'custom',
    start: '2026-09-01T00:00:00.000Z',
    a: null,
    b: null,
  };
  const q = compareQuery(ranges);
  assert.deepEqual(q, { compare: 'ranges', cs: 's1', against: 'custom', cstart: ranges.start, ca: null, cb: null });
  const params = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== null));
  assert.deepEqual(compareFromQuery(params), ranges);
  assert.deepEqual(compareQuery({ ...ranges, mode: 'off' }).compare, null);
  assert.equal(compareFromQuery(new URLSearchParams('compare=nope')), null);
  assert.equal(compareFromQuery(new URLSearchParams('compare=ranges&against=year')).against, 'week');
});

test('the summary says which is higher, by how much, over how many points', () => {
  assert.equal(
    summaryText({ meanA: 10, meanB: 12, diff: 2, pct: 20, shared: 5 }, ['Earlier', 'This range'], '°C'),
    'On average This range is higher by 2 °C (20%): 12 °C against 10 °C, over 5 points where both have readings.',
  );
  // Two means as finely as the difference needs, or they would read the same (#653).
  assert.match(
    summaryText({ meanA: 160.241, meanB: 159.758, diff: -0.483, pct: -0.3, shared: 9 }, ['a', 'b'], 'bar'),
    /lower by 0\.483 bar \(0\.3%\): 159\.76 bar against 160\.24 bar/,
  );
  assert.match(
    summaryText({ meanA: 1, meanB: 0.5, diff: -0.5, pct: -50, shared: 2 }, ['a', 'b'], ''),
    /b is lower by 0\.5 \(50%\)/,
  );
  assert.match(
    summaryText({ meanA: null, meanB: null, diff: null, pct: null, shared: 0 }, ['a', 'b'], ''),
    /no readings at the same points/,
  );
});

test('a difference from an average near zero, against how much its values vary, has no percentage', () => {
  const of = (a, b) => summarise({ a, b, diff: a.map((v, i) => b[i] - v), width: H });
  assert.equal(of([-0.4, 0.5, -0.3, 0.3], [6, 6, 6, 6]).pct, null);
  assert.ok(Math.abs(of([9, 11, 10, 10], [12, 12, 12, 12]).pct - 20) < 1e-9);
  assert.ok(Math.abs(of([0.02, 0.02], [0.03, 0.03]).pct - 50) < 1e-9); // small, but steady
});

test('a signal with almost no readings leads to its latest busy day, on the site’s clock', () => {
  setTimeZone('Europe/Berlin');
  const hour = (at, n) => ({ at, n });
  // Saturday from 00:00 to 06:00 in Berlin (22:00 UTC the day before), one reading on Sunday's end.
  const points = [hour('2026-05-28T23:00:00Z', 40), hour('2026-05-29T22:00:00Z', 6), hour('2026-05-30T03:00:00Z', 6)];
  points.push(hour('2026-05-31T21:59:59Z', 1));
  assert.deepEqual(busyDay(points), { from: '2026-05-29T22:00:00.000Z', to: '2026-05-30T22:00:00.000Z' });
  assert.equal(busyDay(points.slice(3)), null);
  setTimeZone(null);
});

test('readings an hour apart are compared in buckets that each have one', () => {
  const day = 24 * H;
  const hourly = Array.from({ length: 24 }, (_, i) => ({ t: i * H + (i % 2) * 300_000, v: i }));
  const n = bucketsFor([hourly, hourly], day, 240);
  const x = align(hourly, { from: 0, to: day }, hourly, { from: 0, to: day }, n);
  assert.ok(n < 24 && x.a.every((v) => v !== null));
  const dense = Array.from({ length: 1000 }, (_, i) => ({ t: i * 60_000 }));
  assert.equal(bucketsFor([dense, dense], day, 240), 240);
  assert.equal(bucketsFor([[], [{ t: 1 }]], day, 240), 240);
});

// The offer of a busier day is for a range with almost no readings, not for one with few averages.
test('almost no readings: none, one or two, however they are averaged', () => {
  const of = (...ns) => ns.map((n) => ({ n, text: null }));
  for (const few of [of(), of(1), of(1, 1), of(2)]) assert.equal(almostNone(few), true, JSON.stringify(few));
  for (const more of [of(12, 12), of(2640), of(1, 2), of(3), of(1, 1, 1)])
    assert.equal(almostNone(more), false, JSON.stringify(more));
  assert.equal(almostNone([{ n: 1, text: 'DT-1' }]), false); // a code is listed, not charted
});

test('a difference that is only rounding is none, in the words and in the drawn line (#653)', () => {
  const span = { from: 0, to: 3 * H };
  // The same three values, summed in another order: 160.20333333333335 against 160.2033333333333.
  const of = (values) => values.map((v, i) => ({ t: i * H, v }));
  const [a, b] = [of([160.1, 160.2, 160.31]), of([160.31, 160.2, 160.1])];
  const s = summarise({ ...align(a, span, b, span, 3) });
  assert.equal(s.diff, 0);
  assert.equal(s.pct, 0);
  assert.match(summaryText(s, ['a', 'b'], 'bar'), /the same/);
  const together = align(of([0.1 + 0.2]), span, of([0.3]), span, 3);
  assert.equal(together.diff[0], 0);
  // Means near 0 of larger values: 0.1 + 0.2 − 0.3 is 5.6e-17 in one order and 2.8e-17 in another.
  const near = align(of([0.1, 0.2, -0.3]), span, of([-0.3, 0.1, 0.2]), span, 3);
  assert.notEqual(0.1 + 0.2 - 0.3, -0.3 + 0.1 + 0.2);
  assert.equal(summarise(near).diff, 0);
  // Small, but there.
  const large = summarise({ a: [1_700_000_000], b: [1_700_000_001], diff: [], width: H });
  assert.equal(large.diff, 1);
  assert.match(summaryText(large, ['a', 'b'], ''), /higher by 1 .*1,700,000,001 against 1,700,000,000/);
  assert.ok(summarise({ a: [160], b: [160.000001], diff: [], width: H }).diff > 0);
  assert.ok(summarise({ a: [0], b: [1e-12], diff: [], width: H }).diff > 0);
});
