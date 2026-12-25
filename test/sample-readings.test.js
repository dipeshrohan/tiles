// The sample site's readings (#654): packed and unpacked, charts from averages by the hour and the wear
// check. test/fixtures/sample-readings.json holds readings with what js/lib/sample-series.ts and
// js/lib/sample-wear.ts give for them; the API must give the same (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-readings.test.js, then npm run format.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as pack from '../js/lib/sample-pack.ts';
import { cut, hourly, readHours, wholeHours } from '../js/lib/sample-series.ts';
import { numberText, python, wearOf } from '../js/lib/sample-wear.ts';

const MINUTE = 60_000;
const FROM = Date.UTC(2026, 0, 5);

// Every 11 minutes for four and a half days, with half a day off: one steady, one wearing in its last day,
// one around 0 with a last digit too many.
const minutes = Array.from({ length: 590 }, (_, i) => i * 11).filter((m) => m < 2900 || m > 3600);
const signals = {
  steady: { unit: 'bar', values: minutes.map((m) => 1200 + ((m * 7) % 13) / 4) },
  wearing: { unit: null, values: minutes.map((m) => 0.5 + ((m * 3) % 7) / 100 + Math.max(0, m - 5000) / 4096) },
  small: { unit: 'mm', values: minutes.map((m) => Math.sin(m) / 30) },
};
const rowsOf = (tag) => minutes.map((m, i) => ({ at: FROM + m * MINUTE, v: signals[tag].values[i] }));

const last = minutes.at(-1);
const RANGES = [
  [0, 6480, 900],
  [0, 6480, 50],
  [23, 6400, 20], // an hour cut at either end is left out
  [-600, 9000, 60],
  [2800, 3700, 10],
];
// Each at the end, a day before it, and 5 hours after the start, when there is too little to compare.
const WEAR = [
  { recent_hours: 24, baseline_hours: 72, bucket_minutes: 60 },
  { recent_hours: 12, baseline_hours: 36, bucket_minutes: 30, limit: 1300 },
  { recent_hours: 12, baseline_hours: 36, bucket_minutes: 30, limit: 1, direction: 'up' },
  { recent_hours: 12, baseline_hours: 36, bucket_minutes: 30, limit: 0.1, direction: 'down', threshold: 0.125 },
  { recent_hours: 24, baseline_hours: 24, bucket_minutes: 60, limit: -2 },
  { recent_hours: 8, baseline_hours: 24, bucket_minutes: 120 },
];

test('averages by the hour and the wear checks are as the fixture the API is held to', () => {
  const hours = Object.keys(signals).flatMap((tag) =>
    RANGES.map(([from, to, points]) => {
      const at = (m) => FROM + m * MINUTE;
      const gives = readHours(hourly(rowsOf(tag)), at(from), at(to), points, at(last));
      const whole = [Math.ceil(from / 60) * 60, (to > last ? Math.ceil(to / 60) : Math.floor(to / 60)) * 60];
      return { tag, from, to, points, whole, gives };
    }),
  );
  const wear = Object.keys(signals).flatMap((tag) =>
    WEAR.flatMap((asks) =>
      [6480, 5400, 300].map((end) => ({
        tag,
        end,
        asks,
        gives: wearOf({ id: tag, tag, unit: signals[tag].unit }, rowsOf(tag), FROM + end * MINUTE, asks),
      })),
    ),
  );
  assert.deepEqual([...new Set(wear.map((w) => w.gives.verdict))].sort(), ['not_enough_data', 'stable', 'wearing']);
  const now = JSON.parse(JSON.stringify({ from: new Date(FROM).toISOString(), minutes, signals, hours, wear }));
  const file = new URL('./fixtures/sample-readings.json', import.meta.url);
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(file, 'utf8')));
});

test('hours are left out when the range cuts them, and none is no answer', () => {
  const hours = hourly(rowsOf('steady'));
  const at = (m) => FROM + m * MINUTE;
  assert.equal(readHours(hours, at(65), at(110), 10, at(last)), null);
  assert.equal(readHours(hours, at(61), at(200), 10, at(last)).points[0].at, new Date(at(120)).toISOString());
  assert.deepEqual(readHours(hours, at(-500), at(-400), 10, at(last)).points, []);
  assert.deepEqual(readHours(hours, at(9000), at(9010), 10, at(last)).points, []);
});

test('the hour of the latest reading counts as whole once the range goes past it', () => {
  const hours = hourly(rowsOf('steady'));
  const at = (m) => FROM + m * MINUTE;
  const hour = Math.floor(last / 60) * 60;
  assert.ok(last > hour && last < hour + 60); // read partway through its hour
  // Past the reading, though not past the hour: all of that hour's readings are in it.
  const past = readHours(hours, at(0), at(last) + 1, 900, at(last));
  assert.equal(past.points.at(-1).at, new Date(at(hour)).toISOString());
  assert.equal(past.points.at(-1).n, hours.at(-1).n);
  assert.deepEqual(wholeHours(at(0), at(last) + 1, at(last)), { from: at(0), to: at(hour + 60) });
  // Up to the reading (a range's end is left out), the hour is cut.
  assert.equal(
    readHours(hours, at(0), at(last), 900, at(last)).points.at(-1).at,
    new Date(at(hour - 60)).toISOString(),
  );
  assert.deepEqual(wholeHours(at(0), at(last), at(last)), { from: at(0), to: at(hour) });
});

test('numbers packed come back, large and small, negative too', () => {
  for (const n of [[], [0], [5, 5, 5], [-1, 1, -31, 32, 1023, -1024], [1.7e12, 1.7e12 + 5, 0], [2 ** 45, -(2 ** 45)]])
    for (const apart of [false, true]) assert.deepEqual(pack.unpacked(pack.packed(n, apart), apart), n);
  assert.match(pack.packed([1.7e12, -40]), /^[\w-]+$/);
});

test('a week comes back to the last digit, and signals read together share their times', () => {
  const list = Object.keys(signals).map((id) => ({ id, from: id === 'small' ? FROM + 5 : FROM, rows: rowsOf(id) }));
  const data = JSON.parse(JSON.stringify(pack.packWeek(FROM, list)));
  assert.equal(data.times.length, 1);
  for (const s of list) assert.deepEqual(pack.weekOf(data, s.id), { from: s.from, rows: s.rows });
  assert.equal(pack.weekOf(data, 'gone'), null);
});

test('hours come back: a tag’s exactly, an output’s to 9 digits', () => {
  const list = Object.keys(signals).map((id) => ({ id, hours: hourly(rowsOf(id)) }));
  list.push({ id: 'one', hours: hourly([{ at: FROM + 5, v: 3.25 }]) });
  const data = JSON.parse(JSON.stringify(pack.packHours(FROM, list)));
  for (const { id, hours } of list)
    pack.hoursOf(data, id).forEach((h, i) => {
      assert.deepEqual([h.at, h.n], [hours[i].at, hours[i].n]);
      if (id !== 'small' && id !== 'wearing') assert.deepEqual([h.min, h.max], [hours[i].min, hours[i].max]);
      for (const k of ['mean', 'min', 'max']) assert.ok(Math.abs(h[k] - hours[i][k]) < 1e-9 * (Math.abs(h[k]) + 1), id);
    });
});

test('a signal read once an hour comes back with the time of each reading', () => {
  const rows = [3, 65, 130, 1500].map((m) => ({ at: FROM + m * MINUTE + 27, v: m / 4 }));
  const hours = hourly(rows).map((h, i) => ({ ...h, read: rows[i].at }));
  const data = JSON.parse(JSON.stringify(pack.packHours(FROM, [{ id: 's', hours }])));
  assert.deepEqual(pack.hoursOf(data, 's'), hours);
});

test('events come back with their texts, and a bucket of them gives its last', () => {
  const rows = ['P1', 'E7', 'P1'].map((text, i) => ({ at: FROM + i * MINUTE, v: null, text }));
  const back = pack.eventsOf(JSON.parse(JSON.stringify({ s: pack.packEvents(rows) })), 's');
  assert.deepEqual(back, rows);
  const { points } = cut(back, FROM, FROM + 3 * MINUTE, 1);
  assert.deepEqual(
    points.map(({ value, min, n, text }) => ({ value, min, n, text })),
    [{ value: null, min: null, n: 3, text: 'P1' }],
  );
});

test('numbers are written as the API writes them', () => {
  const said = [1234.5, 1235.5, 999.96, 12.345, 0.0001562, 0.000099999, 0.00001234, 5, -0.25, 0, 1e-10, 1234567].map(
    numberText,
  );
  assert.deepEqual(said, [
    ...[
      '1,234',
      '1,236',
      '1,000',
      '12.35',
      '0.0001562',
      '0.0001',
      '1.234e-05',
      '5',
      '-0.25',
      '0',
      '1e-10',
      '1,234,567',
    ],
  ]);
  assert.deepEqual([python(0.5, 0), python(1.5, 0), python(2.675, 2), python(0.125, 2)], ['0', '2', '2.67', '0.12']);
});
