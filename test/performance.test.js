// The warning performance page's logic (T3.10): how its numbers read, and the codes typed in.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { duration, kpis, nearest, parseCodes, share, spread } from '../js/lib/performance.ts';

test('shares round down, so nearly all never reads as all', () => {
  assert.deepEqual(
    [share(null), share(1), share(0.9996), share(0.75), share(0)],
    ['–', '100.0%', '99.9%', '75.0%', '0.0%'],
  );
});

test('durations and their spread read as people say them', () => {
  assert.deepEqual(
    [duration(40), duration(600), duration(7790), duration(3 * 86400)],
    ['40 s', '10 min', '2 h 10 min', '3 days'],
  );
  assert.equal(
    spread({ count: 3, min: 1, p10: 600, median: 7790, p90: 9000, max: 9001 }),
    '2\u00a0h\u00a010\u00a0min (10\u00a0min to\u00a02\u00a0h\u00a030\u00a0min)', // never broken inside a time,
  );
  assert.equal(spread(null), '–');
  // Where all three read the same, one figure says it, also when the seconds differ.
  assert.equal(
    spread({ count: 1, min: 136020, p10: 136020, median: 136020, p90: 136020, max: 136020 }),
    '37\u00a0h\u00a047\u00a0min',
  );
  assert.equal(spread({ count: 2, min: 518400, p10: 518401, median: 518410, p90: 518420, max: 518430 }), '6\u00a0days');
  // One end apart is a range still, whichever it is.
  assert.equal(
    spread({ count: 3, min: 600, p10: 600, median: 600, p90: 1200, max: 1200 }),
    '10\u00a0min (10\u00a0min to\u00a020\u00a0min)',
  );
  assert.equal(
    spread({ count: 3, min: 600, p10: 600, median: 1200, p90: 1200, max: 1200 }),
    '20\u00a0min (10\u00a0min to\u00a020\u00a0min)',
  );
});

test('codes are split at commas and line breaks, trimmed, each once', () => {
  assert.deepEqual(parseCodes(' DT-SEIZURE, DT-LUB\nDT-SEIZURE,, '), ['DT-SEIZURE', 'DT-LUB']);
  assert.deepEqual(parseCodes(''), []);
  assert.equal(parseCodes(Array.from({ length: 60 }, (_, i) => `C${i}`).join(',')).length, 50);
});

test('the headline numbers', () => {
  const totals = {
    warnings: 4,
    true_warnings: 3,
    false_warnings: 1,
    pending_warnings: 1,
    events: 4,
    caught: 3,
    recall: 0.75,
    precision: 0.75,
    false_per_day: 0.2,
    warning_seconds: { count: 3, min: 6080, p10: 6175, median: 6555, p90: 7543, max: 7790 },
    confirmed: { true_alarm: 2, false_alarm: 1, unknown: 0, unresolved: 2 },
  };
  assert.deepEqual(
    kpis(totals).map((k) => [k.value, k.note, k.tone]),
    [
      ['75.0%', '3 of 4 downtime or scrap events', 'good'],
      ['75.0%', '3 of 4; 1 too recent to tell', ''],
      ['66.6%', '2 true, 1 false, 0 unknown, 2 open', ''],
      ['1 h 49 min', '1 h 43 min to 2 h 6 min (10th to 90th percentile)', ''],
    ],
  );
  const none = kpis({
    ...totals,
    recall: null,
    events: 0,
    caught: 0,
    warning_seconds: null,
    confirmed: { true_alarm: 0, false_alarm: 0, unknown: 1, unresolved: 0 },
  });
  assert.deepEqual(
    none.map((k) => k.value),
    ['–', '75.0%', '–', '–'],
  );
  assert.equal(none[3].note, 'no event warned of yet');
  const one = kpis({
    ...totals,
    warning_seconds: { count: 1, min: 6555, p10: 6555, median: 6555, p90: 6555, max: 6555 },
  });
  assert.deepEqual([one[3].value, one[3].note], ['1 h 49 min', '']); // no spread of one
  assert.equal(kpis({ ...totals, recall: 0.25 })[0].tone, 'bad');
});

test('the planned stops nearest to now come first, one that is on among them, in the order of the list', () => {
  const stop = (id, from, to) => ({ id, starts_at: `2026-03-${from}T00:00:00Z`, ends_at: `2026-03-${to}T00:00:00Z` });
  const stops = [
    stop('far', 28, 29),
    stop('next', 12, 13),
    stop('on', '05', 15),
    stop('past', '08', '09'),
    stop('old', '01', '02'),
  ];
  const ids = (n) => nearest(stops, Date.parse('2026-03-10T00:00:00Z'), n).map((s) => s.id);
  assert.deepEqual([ids(1), ids(3), ids(9)], [['on'], ['next', 'on', 'past'], ['far', 'next', 'on', 'past', 'old']]);
});
