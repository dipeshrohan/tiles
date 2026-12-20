// Wear-check parity (T3.13): test/fixtures/wear-check.json holds the browser's demo welder power
// (hourly, up to the scheduled tip swap) and what js/lib/analysis.ts's wearCheck says of each tip;
// the API's wear check (api/src/tiles_api/wear.py, and over HTTP on the same readings) must say the
// same (api/tests/test_wear.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/wear-parity.test.js, then npm run format.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { wearCheck } from '../js/lib/analysis.ts';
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
  };
}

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
  // A 6-hourly signal keeps the calendar window: the same answer as before #566.
  assertClose(fresh.sparse.result, calendar(fresh.sparse.hours));
  // Idle hours change nothing: the same answer as the working hours alone.
  assert.deepEqual(fresh.idle.result, fresh.results.cathode);
  assert.ok(fresh.idle.hours.at(-1) === null && fresh.idle.hours.length > fresh.hours);
  // The cathode tip wears before its swap; the anode doesn't.
  assert.ok(fresh.results.cathode.change > 0.05);
  assert.ok(Math.abs(fresh.results.anode.change) < 0.02);
});
