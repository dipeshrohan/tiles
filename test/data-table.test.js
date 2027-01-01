import { test } from 'vitest';
import assert from 'node:assert/strict';
import { csvField } from '../js/lib/csv.ts';
import {
  clampWidth,
  cleanPrefs,
  dataTable,
  sortRows,
  toCsv,
  VIRTUAL_AFTER,
  visibleColumns,
  windowOf,
} from '../js/lib/data-table.ts';

const cols = [
  { key: 'tag', label: 'Tag', value: (r) => r.tag, cell: (r) => `<code>${r.tag}</code>` },
  { key: 'n', label: 'Count', value: (r) => r.n, cell: (r) => String(r.n ?? ''), numeric: true },
  { key: 'note', label: 'Note', cell: (r) => `<b>${r.note}</b>` },
  { key: 'act', label: 'Actions', srOnly: true, fixed: true, cell: () => '<button>Edit</button>' },
];
const rows = [
  { tag: 'press10', n: 3, note: 'x' },
  { tag: 'press9', n: null, note: 'a, "b"' },
  { tag: 'Press2', n: 12, note: '=SUM(A1)' },
];

test('sorted by a column: numbers and names as people read them, empty ones last, stable', () => {
  assert.deepEqual(
    sortRows(rows, cols, { key: 'tag', dir: 'asc' }).map((r) => r.tag),
    ['Press2', 'press9', 'press10'],
  );
  assert.deepEqual(
    sortRows(rows, cols, { key: 'n', dir: 'desc' }).map((r) => r.n),
    [12, 3, null], // empty last, either way
  );
  assert.deepEqual(
    sortRows(rows, cols, { key: 'n', dir: 'asc' }).map((r) => r.n),
    [3, 12, null],
  );
  assert.deepEqual(sortRows(rows, cols, null), rows); // as the list came
  assert.deepEqual(sortRows(rows, cols, { key: 'note', dir: 'asc' }), rows); // a column without a value doesn't sort
  const ties = [
    { tag: 'a', n: 1 },
    { tag: 'b', n: 1 },
    { tag: 'c', n: 1 },
  ];
  assert.deepEqual(
    sortRows(ties, cols, { key: 'n', dir: 'desc' }).map((r) => r.tag),
    ['a', 'b', 'c'],
  );
});

test('preferences as kept: only known columns and sane values', () => {
  const keys = cols.map((c) => c.key);
  assert.deepEqual(cleanPrefs(null, keys), { sort: null, hidden: [], widths: {}, density: 'comfortable' });
  assert.deepEqual(
    cleanPrefs(
      {
        sort: { key: 'n', dir: 'desc' },
        hidden: ['note', 'gone', 7],
        widths: { tag: 5000, n: 20, gone: 100, note: 'wide' },
        density: 'compact',
      },
      keys,
    ),
    { sort: { key: 'n', dir: 'desc' }, hidden: ['note'], widths: { tag: 800, n: 64 }, density: 'compact' },
  );
  // A column that is off at first (#687) is hidden until someone has chosen, whatever was kept before it.
  assert.deepEqual(cleanPrefs(null, keys, ['n']).hidden, ['n']);
  assert.deepEqual(cleanPrefs({ hidden: ['tag'] }, keys, ['n']).hidden, ['tag', 'n']);
  assert.deepEqual(cleanPrefs({ hidden: ['tag'], chosen: true }, keys, ['n']).hidden, ['tag']);
  assert.equal(cleanPrefs({ sort: { key: 'gone', dir: 'asc' } }, keys).sort, null);
  assert.equal(cleanPrefs({ sort: { key: 'n', dir: 'up' } }, keys).sort, null);
  assert.equal(clampWidth(100.4), 100);
});

test('columns shown: the first and fixed ones always', () => {
  const prefs = { ...cleanPrefs(null, []), hidden: ['tag', 'note', 'act'] };
  assert.deepEqual(
    visibleColumns(cols, prefs).map((c) => c.key),
    ['tag', 'n', 'act'],
  );
});

test('a column for the CSV only is never on the page, nor offered among the columns (T1.18)', () => {
  const only = { key: 'more', label: 'Everything', csvOnly: true, cell: () => 'x' };
  const columns = [{ key: 'tag', label: 'Tag', cell: (r) => r.tag }, { key: 'n', label: 'N', cell: () => '1' }, only];
  assert.deepEqual(
    visibleColumns(columns, { sort: null, hidden: [], widths: {}, density: null }).map((c) => c.key),
    ['tag', 'n'],
  );
  const html = dataTable({ id: 'csv-only', columns, rows: [{ tag: 'a' }], key: (r) => r.tag });
  assert.ok(html.includes('data-table-col="n"') && !html.includes('Everything'));
});

test('virtual rows: the window in view, with some above and below; every row when few', () => {
  assert.deepEqual(windowOf(VIRTUAL_AFTER, 5000, 600, 40), { start: 0, end: VIRTUAL_AFTER });
  assert.deepEqual(windowOf(5000, 0, 600, 40), { start: 0, end: 27 });
  assert.deepEqual(windowOf(5000, 4000, 600, 40), { start: 88, end: 127 });
  assert.deepEqual(windowOf(5000, 1e9, 600, 40), { start: 4999, end: 5000 });
  assert.deepEqual(windowOf(5000, -50, 600, 40), { start: 0, end: 27 });
});

test('a phone’s blocks: for a list drawn whole, never for one placed by a row’s height (#653)', () => {
  const list = (n, more) =>
    dataTable({
      id: `blocks-${n}`,
      columns: cols,
      rows: Array.from({ length: n }, (_, i) => ({ tag: `t${i}`, n: i })),
      key: (r) => r.tag,
      ...more,
    });
  assert.match(list(VIRTUAL_AFTER), /<table class="stacks/);
  assert.match(list(VIRTUAL_AFTER + 1, { pageSize: 50 }), /<table class="stacks/);
  assert.doesNotMatch(list(VIRTUAL_AFTER + 1), /class="stacks|stacks-sort/);
});

test('CSV of the view: its columns (not actions), every row, quoted where needed, no formulas', () => {
  const text = (html) => html.replace(/<[^>]+>/g, '');
  const csv = toCsv(sortRows(rows, cols, { key: 'tag', dir: 'asc' }), cols, text);
  assert.equal(csv, 'Tag,Count,Note\r\nPress2,12,\'=SUM(A1)\r\npress9,,"a, ""b"""\r\npress10,3,x\r\n');
});

test('a CSV field that could run as a formula is kept from it; a negative number, alone or with its unit, is as it is', () => {
  for (const v of [
    '=1+1',
    '+SUM(A1)',
    '-SUM(A1)',
    '@A1',
    '-2+3',
    '-2 +3',
    '+1 ',
    "-1 x|' /C calc'!A0",
    '-1 a(b)',
    '-A1',
    '- 1',
  ])
    assert.equal(csvField(v), `'${v}`, v);
  for (const v of ['-0.5', '+3', '-1e-7', '-0.5 bar', '-40 °C', '-3 l/min', '-2 1/min', '-0.3 °C · 20 Dec 2026'])
    assert.equal(csvField(v), v);
  assert.equal(csvField(-0.5), '-0.5');
  assert.equal(csvField('-0.3 °C · 20 Dec 2026, 23:55 GMT+1'), '"-0.3 °C · 20 Dec 2026, 23:55 GMT+1"');
});
