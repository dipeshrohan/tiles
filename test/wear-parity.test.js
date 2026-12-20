// Wear-check parity (T3.13): test/fixtures/wear-check.json holds the browser's demo welder power
// (hourly, up to the scheduled tip swap) and what js/lib/analysis.ts's wearCheck says of each tip;
// the API's wear check (api/src/tiles_api/wear.py, and over HTTP on the same readings) must say the
// same (api/tests/test_wear.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/wear-parity.test.js, then npm run format.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { wearCheck, workingSlots } from '../js/lib/analysis.ts';
import { generateWeldPower } from '../js/lib/data.ts';
import { median } from '../js/lib/stats.ts';

const file = new URL('./fixtures/wear-check.json', import.meta.url);

function cases() {
  const weld = generateWeldPower();
  const series = weld.series.slice(0, weld.swapAt);
  const keep = (r) => ({ baseline: r.baseline, last: r.last, change: r.change });
  return {
    window_hours: 24,
    hours: series.length,
    cathode: series.map((s) => s.cathode),
    anode: series.map((s) => s.anode),
    results: {
      cathode: keep(wearCheck(weld.series, 'cathode', { until: weld.swapAt })),
      anode: keep(wearCheck(weld.series, 'anode', { until: weld.swapAt })),
    },
    idle: idleCase(
      series.map((s) => s.cathode),
      keep,
    ),
    sparse: sparseCase(keep),
    slots: SLOT_CASES.map(({ name, occupied, total }) => ({
      name,
      occupied,
      total,
      kept: workingSlots(occupied, total),
    })),
  };
}

// workingSlots at its edges (#566): readings every 2 hours, so a gap is idle only when longer than
// 4 x 2 = 8 hours, between readings and after the last; and a signal read every 3 hours with
// hourly bursts, whose usual spacing is the median gap (3: an 8-hour gap isn't idle), not the
// smallest (1: it would be).
const every2 = [0, 2, 4, 6, 8];
const SLOT_CASES = [
  { name: 'gap of 7 hours, under 4 x 2: kept', occupied: [...every2, 15, 17], total: 18 },
  { name: 'gap of exactly 4 x 2: kept', occupied: [...every2, 16, 18], total: 19 },
  { name: 'gap of 9 hours, over 4 x 2: idle', occupied: [...every2, 17, 19], total: 20 },
  { name: 'after the last reading, 7 hours: kept', occupied: every2, total: 15 },
  { name: 'after the last reading, exactly 4 x 2: kept', occupied: every2, total: 16 },
  { name: 'after the last reading, 9 hours: idle', occupied: every2, total: 17 },
  {
    name: 'mixed spacing: the median gap (3), not the smallest (1)',
    occupied: [0, 1, 2, 5, 8, 11, 14, 17, 25, 28],
    total: 29,
  },
  // An even number of gaps (1, 1, 3 and the run's): the usual spacing is the mean of the middle
  // two, 2 (idle past 8 hours), not the lower (1: past 4) nor the upper (3: past 12).
  {
    name: 'even count, a 6-hour gap: kept by the median 2, idle by the lower 1',
    occupied: [0, 1, 2, 5, 11],
    total: 12,
  },
  {
    name: 'even count, a 9-hour gap: idle by the median 2, kept by the upper 3',
    occupied: [0, 1, 2, 5, 14],
    total: 15,
  },
];

// The calendar window, as the check was before #566: the last 24 hours and every hour before.
function calendar(hours) {
  const finite = (xs) => xs.filter((v) => v !== null);
  const base = median(finite(hours.slice(0, hours.length - 24)));
  const last = median(finite(hours.slice(-24)).slice(-4));
  return { baseline: base, last, change: (last - base) / base };
}

// A signal read every 6 hours over 4 days, rising on the last: its gaps are its usual spacing,
// not idle time, so it keeps the calendar window (the last day's 4 readings), as before #566.
function sparseCase(keep) {
  const hours = Array.from({ length: 96 }, (_, h) =>
    h % 6 ? null : h >= 72 ? 100 + (h - 66) / 2 : 100 + (h % 12) / 6,
  );
  const result = wearCheck(
    hours.map((v) => ({ level: v ?? Number.NaN })),
    'level',
  );
  return { hours, result: keep(result) };
}

// #566: the cathode's 72 working hours on a calendar, two shifts a day (16 hours on, 8 idle) and
// ending on an idle weekend (40 hours), null for an idle hour. Skipping the idle hours, the check
// says what it says of the same hours without them.
function idleCase(working, keep) {
  const hours = [];
  working.forEach((v, i) => {
    if (i > 0 && i % 16 === 0) hours.push(...Array(8).fill(null));
    hours.push(v);
  });
  hours.push(...Array(40).fill(null));
  const result = wearCheck(
    hours.map((v) => ({ cathode: v ?? Number.NaN })),
    'cathode',
  );
  return { hours, result: keep(result) };
}

function assertClose(actual, expected, path = '$') {
  if (typeof expected === 'number' && typeof actual === 'number') {
    const ok = Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected));
    assert.ok(ok, `${path}: ${actual} != ${expected}`);
  } else if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual ?? {}), Object.keys(expected), path);
    for (const key of Object.keys(expected)) assertClose(actual[key], expected[key], `${path}.${key}`);
  } else {
    assert.equal(actual, expected, path);
  }
}

test('the wear-check fixture matches this model', () => {
  const fresh = cases();
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, JSON.stringify(fresh));
  assertClose(fresh, JSON.parse(readFileSync(file, 'utf8')));
  // The edges, written out: an empty run is idle only when more than 4 times the usual spacing.
  const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
  const kept = Object.fromEntries(fresh.slots.map((c) => [c.name, c.kept]));
  assert.deepEqual(kept['gap of 7 hours, under 4 x 2: kept'], range(0, 18));
  assert.deepEqual(kept['gap of exactly 4 x 2: kept'], range(0, 19));
  assert.deepEqual(kept['gap of 9 hours, over 4 x 2: idle'], [...range(0, 9), ...range(17, 20)]);
  assert.deepEqual(kept['after the last reading, 7 hours: kept'], range(0, 15));
  assert.deepEqual(kept['after the last reading, exactly 4 x 2: kept'], range(0, 16));
  assert.deepEqual(kept['after the last reading, 9 hours: idle'], range(0, 9));
  assert.deepEqual(kept['mixed spacing: the median gap (3), not the smallest (1)'], range(0, 29));
  assert.deepEqual(kept['even count, a 6-hour gap: kept by the median 2, idle by the lower 1'], range(0, 12));
  assert.deepEqual(kept['even count, a 9-hour gap: idle by the median 2, kept by the upper 3'], [...range(0, 6), 14]);
  // A 6-hourly signal keeps the calendar window: the same answer as before #566.
  assertClose(fresh.sparse.result, calendar(fresh.sparse.hours));
  // Idle hours change nothing: the same answer as the working hours alone.
  assert.deepEqual(fresh.idle.result, fresh.results.cathode);
  assert.ok(fresh.idle.hours.at(-1) === null && fresh.idle.hours.length > fresh.hours);
  // The cathode tip wears before its swap; the anode doesn't.
  assert.ok(fresh.results.cathode.change > 0.05);
  assert.ok(Math.abs(fresh.results.anode.change) < 0.02);
});
