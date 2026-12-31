import { chartData } from '../js/lib/chart-data.ts';
import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import {
  dumbbell,
  fitWidth,
  hbars,
  heatmap,
  LABEL_LINE,
  lineChart,
  listed,
  rowLabel,
  rowLabels,
  rowTops,
  timeChart,
} from '../js/lib/svg.ts';
import { setTimeZone } from '../js/lib/format.ts';
import { forestPlot } from '../js/lib/datasets.ts';

afterEach(() => {
  delete globalThis.document;
});

const withMain = (clientWidth) => {
  globalThis.document = { querySelector: (sel) => (sel === 'main' ? { clientWidth } : null) };
};

test('charts are drawn to the width the page gives them, within limits', () => {
  assert.equal(fitWidth(1040), 1040); // outside a browser: the design width
  withMain(3204); // an ultrawide screen: (3204 - 48) - 40
  assert.equal(fitWidth(1040), 3116);
  withMain(900); // a small screen: never narrower than designed, until its place is known (toFit)
  assert.equal(fitWidth(1040), 1040);
  withMain(10000); // at most three times the design width
  assert.equal(fitWidth(1040), 3120);
});

const texts = (svg) =>
  [...svg.matchAll(/<text class="([^"]*)"([^>]*)>([^<]*)</g)].map(([, cls, rest, text]) => ({
    cls,
    text,
    ...Object.fromEntries([...rest.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])),
  }));

test('long values beside a chart are squeezed into the space there; small ones are written out (#653)', () => {
  const ticks = (values) =>
    texts(lineChart({ series: [{ values, color: 'red' }] })).filter(
      (x) => x.cls === 'tick' && x['text-anchor'] === 'end',
    );
  const large = ticks([-1000000, 1000000]);
  assert.deepEqual(
    large.map((x) => [x.text, x.textLength]),
    [
      ['-1,000,000', '46'],
      ['-500,000', '46'],
      ['0', undefined],
      ['500,000', undefined],
      ['1,000,000', '46'],
    ],
  );
  assert.deepEqual(
    ticks([0, 0.000002]).map((x) => x.text),
    ['0.0000000', '0.0000005', '0.0000010', '0.0000015', '0.0000020'],
  );
});

test('the words under a chart stay within it at both ends (#653)', () => {
  const width = 316;
  const svg = lineChart({
    series: [{ values: [1, 2, 3, 4, 5, 6, 7], color: 'red' }],
    xFormat: (i) => `${i + 10} December`,
    width,
  });
  const under = texts(svg).filter((x) => x['text-anchor'] === 'middle');
  assert.ok(under.length > 1);
  for (const x of under) {
    const half = x.text.length * 3.5;
    assert.ok(Number(x.x) - half >= 0 && Number(x.x) + half <= width, `${x.text} at ${x.x}`);
  }
});

test('the names of marks close together, or at the end of the chart, stay apart and within it (#653)', () => {
  const marks = (width) =>
    texts(
      lineChart({
        series: [{ values: Array.from({ length: 100 }, (_, i) => i), color: 'red' }],
        markers: [
          { x: 70, label: 'DT-102', color: 'red' },
          { x: 95, label: 'DT-103', color: 'red' },
        ],
        width,
      }),
    ).filter((x) => x.cls === 'tick strong');
  const [a, b] = marks(316);
  assert.equal(a['text-anchor'], undefined);
  assert.equal(b['text-anchor'], 'end'); // on the other side of its line
  assert.equal(Number(b.y) - Number(a.y), LABEL_LINE); // and under the one it would meet
  const wide = marks(900);
  assert.equal(wide[0].y, wide[1].y);
});

test('a narrow comparison has its names above its lines, and values that don’t meet (#653)', () => {
  const chart = (width, b = 1371) =>
    texts(
      dumbbell({
        rows: [{ label: 'Cathode sheet', sub: 'stiff', a: 1237, b }],
        domain: [1050, 1400],
        xLabel: 'Tension',
        width,
      }),
    );
  const name = (all) => all.find((x) => x.text === 'Cathode sheet');
  assert.equal(name(chart(1040))['text-anchor'], 'end');
  const narrow = name(chart(316));
  assert.deepEqual([narrow['text-anchor'], narrow.x], ['start', '0']);
  const ticks = chart(316).filter((x) => x.cls === 'tick' && /^1,[0-9]50$|^1,[0-9]00$/.test(x.text));
  for (let i = 1; i < ticks.length; i++) assert.ok(Number(ticks[i].x) - Number(ticks[i - 1].x) > 35);
  const values = chart(316, 1244).filter((x) => x.text === '1,237' || x.text === '1,244');
  assert.deepEqual(
    values.map((x) => x['text-anchor']),
    ['end', 'start'],
  );
});

test('a chart grows at most one and a half times its drawn size', () => {
  const svg = lineChart({ series: [{ values: [1, 2, 3], color: 'red' }], width: 480, height: 200 });
  assert.match(svg, /viewBox="0 0 480 200" style="max-width:720px"/);
});

// What a screen reader is told about a chart: its name, and the numbers a reader takes from it.
// A chart readable point by point (U5.03) comes in a box with its tools, and adds how to read it.
const HINT = '. Point at it, or focus it and use the arrow keys, to read each value';
const label = (box) => {
  const svg = box.slice(box.indexOf('<svg'));
  assert.match(svg, /^<svg [^>]*role="img"/);
  assert.doesNotMatch(svg, /^<svg[^>]*><title>/, 'no title as well: it would be read twice');
  return svg.match(/aria-label="([^"]*)"/)?.[1]?.replace(HINT, '');
};

test('a line chart names its lines and their ranges, its windows and its marks', () => {
  const svg = lineChart({
    series: [
      { values: [1, 2, null, 4.5], color: 'red', label: 'Friction' },
      { values: [3, 3, 3, 3], color: 'blue', label: 'Threshold' },
    ],
    bands: [{ from: 1, to: 2, color: 'pink' }],
    markers: [{ x: 3, label: 'Seizure', color: 'red' }],
    xLabel: 'shot',
    yLabel: 'kN',
    title: 'Plunger friction',
  });
  assert.equal(
    label(svg),
    'Plunger friction. 4 points along shot; Friction 1 to 4.5; Threshold 3; 1 shaded window; marked: Seizure',
  );
  assert.match(
    label(lineChart({ series: [{ values: [5, 6], color: 'x' }], yLabel: 'bar' })),
    /^bar\. 2 points; values 5 to 6$/,
  );
});

test('a time chart gives its span, its values and latest, its levels and shaded stretches', () => {
  const t0 = Date.parse('2026-10-09T10:00:00Z');
  const points = [0, 1, 2].map((i) => ({ t: t0 + i * 60_000, v: 100 + i, lo: 100 + i, hi: 100 + i }));
  const svg = timeChart({
    points,
    from: t0,
    to: t0 + 3 * 60_000,
    gap: 120_000,
    yLabel: 'N',
    title: 'dc1.friction',
    levels: [{ v: 150, label: 'threshold' }],
    spans: [{ from: t0, to: t0 + 60_000 }],
  });
  assert.equal(
    label(svg),
    'dc1.friction. 3 readings from 9 Oct 2026, 10:00 UTC to 9 Oct 2026, 10:03 UTC; values 100 to 102; latest 102 at 9 Oct 2026, 10:02 UTC; threshold 150; 1 shaded stretch',
  );
  // Small values keep three significant digits, and a range that reads as one number says it once.
  const tiny = [0.000234, 0.000912].map((v, i) => ({ t: t0 + i * 60_000, v, lo: v, hi: v }));
  assert.match(
    label(timeChart({ points: tiny, from: t0, to: t0 + 120_000, gap: 120_000, yLabel: 'mm' })),
    /values 0\.000234 to 0\.000912; latest 0\.000912/,
  );
  const flat = [5.001, 5.002].map((v, i) => ({ t: t0 + i * 60_000, v, lo: v, hi: v }));
  assert.match(label(timeChart({ points: flat, from: t0, to: t0 + 120_000, gap: 1e6 })), /values 5; latest 5/);
  const empty = timeChart({ points: [], from: t0, to: t0 + 1, gap: 1, yLabel: 'N' });
  assert.equal(label(empty), 'N. No readings from 9 Oct 2026, 10:00 UTC to 9 Oct 2026, 10:00 UTC');
});

test('a chart is read out in the site’s time, its zone named, as its axis is drawn (#654)', () => {
  const t0 = Date.parse('2026-10-09T10:00:00Z');
  const points = [0, 1].map((i) => ({ t: t0 + i * 60_000, v: 1, lo: 1, hi: 1 }));
  setTimeZone('Europe/Berlin');
  try {
    assert.match(
      label(timeChart({ points, from: t0, to: t0 + 120_000, gap: 1e6 })),
      /from 9 Oct 2026, 12:00 CEST to 9 Oct 2026, 12:02 CEST;.* at 9 Oct 2026, 12:01 CEST/,
    );
  } finally {
    setTimeZone(null);
  }
});

test('a chart keeps room above its peak and below its lowest level, whose label stays off the times (#653)', () => {
  const t0 = Date.parse('2026-10-09T10:00:00Z');
  const points = [3, 40, 7].map((v, i) => ({ t: t0 + i * 60_000, v, lo: v, hi: v }));
  const time = timeChart({
    points,
    from: t0,
    to: t0 + 180_000,
    gap: 120_000,
    levels: [
      { v: 5, label: 'threshold' },
      { v: 2, label: 'baseline', below: true },
    ],
  });
  const line = lineChart({ series: [{ values: [3, 40, 7], color: 'x' }] });
  for (const [name, svg] of [
    ['time', time],
    ['line', line],
  ]) {
    const height = Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)[1]);
    const ys = [...svg.matchAll(/<path[^>]* d="(M[^"]+)"/g)]
      .flatMap((m) => [...m[1].matchAll(/[ML ]?[\d.]+[ ,]([\d.]+)/g)])
      .map((m) => Number(m[1]));
    assert.ok(ys.length >= 3, name);
    // What is read out points at the line drawn.
    const data = chartData(/data-chart="([^"]+)"/.exec(svg)[1]);
    assert.deepEqual(
      data.series[0].ys.map((v) => v.toFixed(1)),
      ys.slice(0, 3).map((v) => v.toFixed(1)),
      name,
    );
    // 24 is the plot's top edge, 30 the times' room at the bottom.
    assert.ok(Math.min(...ys) >= 24 + 12, `${name}: the peak at ${Math.min(...ys)}`);
    assert.ok(Math.max(...ys) <= height - 30 - 12 + 0.1, `${name}: the lowest at ${Math.max(...ys)} of ${height}`);
  }
  // The levels lie on the readings' scale: 3 and 40 say where 5 and 2 are.
  const [y3, y40] = chartData(/data-chart="([^"]+)"/.exec(time)[1]).series[0].ys;
  const at = (v) => y3 + ((v - 3) / 37) * (y40 - y3);
  const levels = [...time.matchAll(/<line class="level l\d"[^>]* y1="([\d.]+)" y2="([\d.]+)"/g)];
  assert.deepEqual(
    levels.map((m) => [m[1], m[2]]),
    [5, 2].map((v) => [at(v).toFixed(1), at(v).toFixed(1)]),
  );
  const base = Number(/<text[^>]* y="([\d.]+)"[^>]*>baseline</.exec(time)[1]);
  const times = Number(/<text[^>]* y="([\d.]+)"[^>]*>10:0\d:00</.exec(time)[1]);
  assert.ok(times - base >= 12, `baseline at ${base}, the times at ${times}`);
  // An end the page sets is the chart's edge.
  const fixed = lineChart({ series: [{ values: [0, 1], color: 'x' }], yMin: 0, yMax: 1 });
  assert.match(fixed, /[ ,]24(\.0)?["LM ]/);
});

test('a chart’s levels are told apart: names in reach of each other, a key that says each one’s line and value (#653)', () => {
  const t0 = Date.parse('2026-10-09T10:00:00Z');
  const chart = (width, levels, hours = 1) =>
    timeChart({
      points: [0, 100].map((v, i) => ({ t: t0 + i * 60_000, v, lo: v, hi: v })),
      from: t0,
      to: t0 + hours * 3_600_000,
      gap: 120_000,
      width,
      levels,
    });
  const names = (svg) =>
    [...svg.matchAll(/<text class="axis" x="([\d.]+)" y="([\d.]+)">([^<]+)</g)].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      text: m[3],
    }));
  // Close together, or at the foot: each name has a line of its own, within the chart.
  for (const vs of [
    [50, 50.1, 50.2],
    [0, 0.1, 0.2],
    [100, 99.9, 99.8],
  ]) {
    const ys = names(
      chart(
        900,
        vs.map((v, i) => ({ v, label: `level ${i}` })),
      ),
    )
      .map((n) => n.y)
      .sort((a, b) => a - b);
    assert.equal(ys.length, 3);
    assert.ok(ys[2] <= 220 - 30, `${vs}: ${ys}`); // above the times
    ys.forEach((y, i) => assert.ok(!i || y - ys[i - 1] >= LABEL_LINE - 0.1, `${vs}: ${ys}`));
  }
  // In a key: each name after the one before it, its value included (7 a letter, nothing to measure by).
  const levels = [
    { v: 123456, label: 'a' },
    { v: 110050, label: 'b' },
    { v: 100050, label: 'c' },
  ];
  const svg = chart(360, levels);
  const key = names(svg);
  assert.deepEqual(key.map((n) => n.text).sort(), ['a 123,456', 'b 110,050', 'c 100,050']);
  assert.ok(new Set(key.map((n) => n.y)).size < 3, 'two of them share a row');
  for (const a of key)
    for (const b of key)
      if (a !== b && a.y === b.y && a.x < b.x) assert.ok(b.x - 24 >= a.x + a.text.length * 7, `${a.text}, ${b.text}`);
  // Each value as finely as the chart's range shows it.
  const values = (lo, hi, v) => {
    const points = [lo, hi].map((x, i) => ({ t: t0 + i * 60_000, v: x, lo: x, hi: x }));
    const to = t0 + 120_000;
    return names(timeChart({ points, from: t0, to, gap: 120_000, width: 360, levels: [{ v, label: 'a' }] }))[0].text;
  };
  assert.equal(values(98, 115, 100.5), 'a 100.5');
  assert.equal(values(1500, 2400, 1809.6), 'a 1,810');
  assert.equal(values(0.001, 0.004, 0.0012), 'a 0.0012');
  assert.equal(values(-1, 1, -0), 'a 0');
  // The line in the key is the level's own.
  const groups = [...svg.matchAll(/<g data-part="levels">(.*?)<\/g>/g)].map((m) =>
    [...m[1].matchAll(/class="level (l\d)"/g)].map((c) => c[1]),
  );
  assert.equal(groups.length, 3);
  for (const [line, shown] of groups) assert.equal(shown, line);
  assert.equal(new Set(groups.map((g) => g[0])).size, 3);
  // The times have room for their labels, however little the names leave the plot.
  for (const [width, label] of [
    [360, 'limit'],
    [500, 'a limit with a very long name'],
  ])
    for (const hours of [1, 6, 24, 72, 168, 720]) {
      const xs = [
        ...chart(width, [{ v: 5, label }], hours).matchAll(/x="([\d.]+)" y="[\d.]+" text-anchor="middle"/g),
      ].map((m) => Number(m[1]));
      xs.forEach((x, i) => assert.ok(!i || x - xs[i - 1] >= 44, `${width} px, ${hours} h: ${xs}`));
    }
});

test('a line chart’s axis name has room under a last label that stands above it', () => {
  const chart = (label) =>
    lineChart({
      series: [{ values: [1, 2, 3, 4, 5], color: 'red' }],
      xFormat: () => label,
      xLabel: 'seit Beginn',
      width: 360,
    });
  const foot = (svg) => {
    const ys = (cls) =>
      [...svg.matchAll(new RegExp(`<text class="${cls}" x="[\\d.]+" y="([\\d.]+)"`, 'g'))].map((m) => +m[1]);
    return Math.max(...ys('axis')) - Math.max(...ys('tick'));
  };
  assert.ok(foot(chart('+11 Tage 16 h')) >= 18);
  const wide = lineChart({ series: [{ values: [1, 2, 3, 4, 5], color: 'red' }], xLabel: 'x', width: 900 });
  assert.ok(foot(wide) >= 10);
});

// The browser's measuring, played: every letter 7 wide.
function measured(run) {
  const real = globalThis.document;
  globalThis.document = {
    createElement: () => {
      let drawn = [];
      return {
        set innerHTML(html) {
          drawn = [...html.matchAll(/<text[^>]*>/g)].map(() => ({ getSubStringLength: (_, n) => n * 7 }));
        },
        querySelectorAll: () => drawn,
        remove() {},
      };
    },
    body: { append() {} },
  };
  try {
    return run();
  } finally {
    globalThis.document = real;
  }
}

test('row labels get the room they need, then more lines, and are never cut (#607)', () => {
  // Nothing to measure outside a browser: the chart's own room, each label on a line.
  assert.deepEqual(rowLabels(['Anode · tension'], 'label', 100, 200), { room: 100, lines: [['Anode · tension']] });
  measured(() => {
    assert.deepEqual(rowLabels(['Speed', ''], 'label', 100, 200), { room: 100, lines: [['Speed'], ['']] });
    assert.deepEqual(rowLabels(['x'.repeat(20)], 'label', 100, 200).room, 140);
    // Broken after a space, an underscore or a dot; within a word only when it is too long by itself.
    const { room, lines } = rowLabels(
      ['Vorspannung  des Stapels', 'dry_room_dew_point', 'y'.repeat(25)],
      'tick',
      50,
      84,
    );
    assert.deepEqual(lines, [
      ['Vorspannung', 'des Stapels'],
      ['dry_room_', 'dew_point'],
      ['y'.repeat(12), 'y'.repeat(12), 'y'],
    ]);
    assert.equal(room, 84);
    // An emoji isn't cut in half.
    assert.deepEqual(rowLabels(['abc😀😀'], 'tick', 10, 28).lines, [['abc', '😀😀']]);
  });
  assert.equal(rowLabel(['a<b'], 'label', 90, 20), '<text class="label" x="90" y="20" text-anchor="end">a&lt;b</text>');
  assert.equal(
    rowLabel(['one', 'two'], 'tick', 90, 20),
    '<text class="tick" x="90" y="13" text-anchor="end"><tspan x="90">one</tspan><tspan x="90" dy="14">two</tspan></text>',
  );
  assert.deepEqual(rowTops([['a'], ['b', 'c'], ['d']], 24), [0, 24, 62, 86]);
});

// Wrapped labels move what is around them (#607): each letter 7 wide, a long word per line.
test('a row grows with its label, and the next row starts after it (#607)', () => {
  const long = `${'a'.repeat(30)} ${'b'.repeat(30)} ${'c'.repeat(30)}`; // three lines: two more than the row has
  const nums = (html, re) => [...html.matchAll(re)].map((m) => Number(m[1]));
  const height = (html) => nums(html, /viewBox="0 0 \S+ (\S+)"/g)[0];
  measured(() => {
    // The forest plot: the marks are beside the middle of the label, and the next row two lines lower.
    const effect = (variable) => ({ variable, segment: null, effect: 1, ci_low: 0.5, ci_high: 1.5, clear: true });
    const forest = (first) => forestPlot([effect(first), effect('Speed')], false);
    const marks = (html) => nums(html, /<circle[^>]* cy="([^"]+)"/g);
    const [one, two] = marks(forest('Tension'));
    assert.deepEqual(marks(forest(long)), [one + LABEL_LINE, two + 2 * LABEL_LINE]);
    assert.equal(height(forest(long)), height(forest('Tension')) + 2 * LABEL_LINE);

    // The dumbbell: the line under its label counts too.
    const dumb = (first) =>
      dumbbell({
        rows: [
          { a: 12, b: 10, ...first },
          { label: 'Next', sub: 'N', a: 12, b: 10 },
        ],
        domain: [0, 20],
      });
    const short = dumb({ label: 'Anode', sub: 'N' });
    for (const [row, more] of [
      [{ label: 'Anode', sub: long }, 2],
      [{ label: long, sub: 'N' }, 2],
      [{ label: long, sub: long }, 4],
    ]) {
      const grown = dumb(row);
      assert.equal(height(grown), height(short) + more * LABEL_LINE);
      assert.equal(marks(grown).at(-1), marks(short).at(-1) + more * LABEL_LINE);
    }

    // The bars: a bar is centred on its label's lines, and its value beside it.
    const bars = (first) =>
      hbars({
        items: [
          { label: first, value: 1 },
          { label: 'Speed', value: 2 },
        ],
      });
    const tops = (html) => nums(html, /<rect[^>]* y="([^"]+)"/g);
    const values = (html) => nums(html, /<text class="tick"[^>]* y="([^"]+)"/g);
    const [a, b] = tops(bars('Tension'));
    assert.deepEqual(tops(bars(long)), [a + LABEL_LINE, b + 2 * LABEL_LINE]);
    assert.deepEqual(values(bars(long)), [
      values(bars('Tension'))[0] + LABEL_LINE,
      values(bars('Tension'))[1] + 2 * LABEL_LINE,
    ]);
    // Three lines, the middle one where a single line would be beside its bar.
    const labels = (html) => nums(html, /<text class="label"[^>]* y="([^"]+)"/g);
    assert.equal(labels(bars(long))[0] + LABEL_LINE - tops(bars(long))[0], labels(bars('Tension'))[0] - a);
    assert.equal(height(bars(long)), height(bars('Tension')) + 2 * LABEL_LINE);
  });
});

test('bars, dumbbells and heatmaps list their values', () => {
  const bars = hbars({
    items: [
      { label: 'Tension', value: 0.9 },
      { label: 'Speed', value: -0.2 },
    ],
    title: 'Effect size',
    format: (v) => v.toFixed(1),
  });
  assert.equal(label(bars), 'Effect size. Tension 0.9 and Speed -0.2');
  const dumb = dumbbell({ rows: [{ label: 'Anode', a: 12, b: 10 }], domain: [0, 20], xLabel: 'Tension (N)' });
  assert.equal(label(dumb), 'Tension (N). Anode: 12 against 10');
  const heat = heatmap({
    xs: [1, 2],
    ys: [10, 20],
    grid: [
      [5, 6],
      [7, 9],
    ],
    min: 5,
    max: 9,
    xLabel: 'speed',
    yLabel: 'force',
    format: (v) => `${v} mm`,
  });
  assert.equal(
    label(heat),
    'Parameter sweep. 2 × 2 grid of speed by force; lowest 5 mm at speed 1.0, force 10.0; highest 9 mm at speed 2.0, force 20.0',
  );
});

test('lists read as a sentence, and long ones say how many more', () => {
  assert.equal(listed([]), '');
  assert.equal(listed(['a']), 'a');
  assert.equal(listed(['a', 'b', 'c']), 'a, b and c');
  assert.equal(listed(['a', 'b', 'c', 'd'], 2), 'a, b and 2 more');
});

test('lineChart: a value alone between gaps is a dot, one beside another isn’t', () => {
  const dots = (values) =>
    [
      ...lineChart({
        series: [
          { values: [1, 2], color: 'red' },
          { values, color: 'blue' },
        ],
      }).matchAll(/<circle [^>]*>/g),
    ].map(([c]) => c);
  assert.equal(dots([1, null, 3, null, 4, 5]).length, 2); // 1 and 3; 4 and 5 join
  assert.equal(dots([null, 2, null]).length, 1);
  assert.equal(dots([null, null, 2]).length, 1); // the last one
  assert.equal(dots([1, 2, 3]).length, 0);
  assert.match(dots([null, 2, null])[0], /data-part="s1".*fill="blue"/); // hidden with its line
});

test('the values of two dots, however close, never meet and stand on their own sides (#653)', () => {
  for (const width of [316, 1040])
    for (const b of [100, 100.4, 101, 103, 106, 110, 120, 140]) {
      const all = texts(dumbbell({ rows: [{ label: 'Sheet', a: 100, b }], domain: [50, 150], width }));
      const one = all.find((x) => x.cls === 'tick strong'); // the lower one
      const two = all.find((x) => x.cls === 'tick' && x.y === one.y);
      // A letter up to 7 wide.
      const end = one['text-anchor'] === 'end' ? Number(one.x) : Number(one.x) + one.text.length * 3.5;
      const start = two['text-anchor'] === 'start' ? Number(two.x) : Number(two.x) - two.text.length * 3.5;
      assert.ok(start - end >= 5.9, `${width}, 100 and ${b}: ${end} to ${start}`);
    }
});
