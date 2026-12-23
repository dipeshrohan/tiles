// Past maintenance jobs from a maintenance system's export (T13.06): which column holds what, and the
// rows as the jobs sent to the API.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv } from '../js/lib/csv.ts';
import {
  isHidden,
  jobProblems,
  looksLikeJobs,
  maintenanceJobs,
  suggestJobs,
  summarizeJobs,
} from '../js/lib/maintenance.ts';
import { dayStart, filtersForm, queryFor } from '../js/lib/maintenance-page.ts';
import { setTimeZone } from '../js/lib/format.ts';
import { mayBeJobs } from '../js/views/imports.ts';
import { jobForm, jobPreview, jobSummary } from '../js/lib/jobs-page.ts';

const HEADER = 'work_order,type,asset,component,code,reported,technician,labour_hours,parts_cost_eur'.split(',');
const ROW = ['WO-1', 'Corrective', 'DC-01', '', 'DT-ELE', '2026-03-01T08:00:00+01:00', 'A. Person', '1.5', '0.0'];
const row = (over) => HEADER.map((h, i) => over[h] ?? ROW[i]);
const plant = (name) =>
  parseCsv(readFileSync(new URL(`../data/sample-plants/${name}/cmms/work-orders.csv`, import.meta.url), 'utf8'));

test.each([
  ['die-casting', 2800, 446, 'EUR'],
  ['battery', 1311, 530, 'EUR'],
  ['graphene', 794, 510, 'GBP'],
  ['biologics', 394, 288, 'EUR'],
])("the %s plant's export is recognised and read whole", (name, count, noComponent, currency) => {
  const [header, ...rows] = plant(name);
  assert.equal(looksLikeJobs(header) && mayBeJobs(header), true);
  const m = suggestJobs(header, rows, 'UTC');
  assert.equal(m.currency, currency);
  assert.deepEqual(jobProblems(m), []);
  const stats = summarizeJobs(rows, m);
  assert.deepEqual([stats.jobs, stats.rows, stats.skipped], [count, count, {}]);
  const jobs = [...maintenanceJobs(rows, m)];
  assert.equal(jobs.filter((j) => j.component === null).length, noComponent);
  // Every column but the person's, value by value.
  const named = Object.fromEntries(header.map((h, i) => [h, i]));
  assert.equal(Object.keys(jobs[0]).length, header.length - 1);
  jobs.forEach((j, i) => {
    const cell = (h) => rows[i][named[h]];
    assert.equal(j.work_order, cell('work_order'));
    for (const f of ['type', 'asset', 'component', 'code', 'parts', 'description']) assert.equal(j[f] ?? '', cell(f));
    for (const f of ['reported', 'started', 'finished'])
      assert.equal(Date.parse(j[`${f}_at`]), Date.parse(cell(f)), j.work_order);
    assert.equal(j.labour_hours, Number(cell('labour_hours')));
    assert.equal(j.parts_cost, Number(cell(`parts_cost_${currency.toLowerCase()}`)));
  });
  const people = new Set(rows.map((r) => r[named.technician]));
  const sent = JSON.stringify(jobs);
  for (const person of people) assert.ok(!sent.includes(person), person);
});

test("people's columns and the old answer key are never offered, shown or sent", () => {
  for (const h of ['technician', 'Assigned to', 'Performed By', 'episode', 'Techniker', 'Bearbeiter', 'reported_by'])
    assert.equal(isHidden(h), true, h);
  for (const h of ['reported', 'component', 'order_type', 'code']) assert.equal(isHidden(h), false, h);
  const header = [...HEADER, 'episode'];
  const rows = [[...ROW, 'E-7']];
  const m = suggestJobs(header, rows, 'UTC');
  const shown = jobForm(header, m, []) + jobPreview(header, rows, m);
  assert.doesNotMatch(shown, /technician|episode|A\. Person|E-7/);
  assert.match(shown, /WO-1/);
  assert.match(jobSummary(header, rows, m), /Columns left out: technician, episode\. Who did a job is never imported/);
});

test('columns are found in German, with a currency in brackets, decimal commas and day-first times', () => {
  const header = ['Auftragsnummer', 'Auftragsart', 'Anlage', 'Gemeldet am', 'Arbeitsstunden', 'Teilekosten [CHF]'];
  const rows = [['4711', 'Störung', 'DC-01', '01.03.2026 08:00', '1,5', '12,40']];
  assert.equal(looksLikeJobs(header) && mayBeJobs(header), true);
  const m = suggestJobs(header, rows, 'Europe/Berlin');
  assert.deepEqual([m.timeFormat, m.decimalComma, m.currency], ['dmy', true, 'CHF']);
  assert.deepEqual(
    [...maintenanceJobs(rows, m)],
    [
      {
        work_order: '4711',
        type: 'Störung',
        asset: 'DC-01',
        reported_at: '2026-03-01T07:00:00.000000Z',
        labour_hours: 1.5,
        parts_cost: 12.4,
      }, // no component, parts…: not in the file, so not sent, and what Tiles has of them stays
    ],
  );
  assert.equal(suggestJobs(['Parts cost (€)'], [], 'UTC').currency, 'EUR');
  assert.equal(suggestJobs(['parts_cost'], [], 'UTC').currency, '');
});

test('a file of readings is not taken for jobs', () => {
  assert.equal(looksLikeJobs(['time', 'temp', 'pressure']), false);
  assert.equal(looksLikeJobs(['TagName', 'TimeStamp', 'Value']), false);
});

test('a mapping says what is missing, doubled or wrong, by its field', () => {
  const m = suggestJobs(HEADER, [ROW], 'UTC');
  assert.deepEqual(jobProblems(m), []);
  const bad = {
    ...m,
    columns: { ...m.columns, type: undefined, code: m.columns.asset },
    timeZone: 'Mars',
    currency: 'eu',
  };
  assert.deepEqual(
    jobProblems(bad)
      .map((p) => p.name)
      .sort(),
    ['code', 'currency', 'timeZone', 'type'],
  );
  assert.deepEqual(jobProblems({ ...m, columns: { ...m.columns, parts_cost: undefined }, currency: '' }), []);
});

test('a row that cannot be read whole is skipped and counted, and the first of an order number stays', () => {
  const rows = [
    row({}),
    row({ code: 'DT-ROB' }), // WO-1 again
    row({ work_order: 'WO-2', type: ' ' }),
    row({ work_order: 'WO-3', reported: 'yesterday' }),
    row({ work_order: 'WO-4', reported: '2260-03-01T08:00:00Z' }),
    row({ work_order: 'WO-5', labour_hours: 'two' }),
    row({ work_order: 'WO-6', labour_hours: '-1' }),
    row({ work_order: 'WO-7', component: 'x'.repeat(201) }),
    row({ work_order: 'WO-8', labour_hours: '', component: '😀'.repeat(200) }),
  ];
  const m = suggestJobs(HEADER, rows, 'UTC');
  const jobs = [...maintenanceJobs(rows, m)];
  assert.deepEqual(
    jobs.map((j) => [j.work_order, j.code, j.labour_hours]),
    [
      ['WO-1', 'DT-ELE', 1.5],
      ['WO-8', 'DT-ELE', null],
    ],
  );
  const stats = summarizeJobs(rows, m);
  assert.deepEqual(stats.skipped, {
    'with an order number already in the file': 1,
    'with something every job needs missing': 1,
    'unreadable time': 2,
    'not a number': 2,
    'text too long or not plain': 1,
  });
  assert.deepEqual(stats.examples[0], { row: 3, message: 'with an order number already in the file: WO-1' });
  assert.match(jobSummary(HEADER, rows, m), /2 jobs in 9 rows, reported from 1 Mar 2026/);
  assert.match(jobSummary(HEADER, rows, m), /same order number, this file.*s values replace it/); // said before importing
});

test("the history's filters are what the API takes: the last day whole, on the site's clock", () => {
  setTimeZone('Europe/Berlin');
  try {
    const q = queryFor({ page: 3, asset: 'DC-01', from: '2026-03-28', to: '2026-03-29' });
    assert.deepEqual(
      [q.asset, q.limit, q.offset, q.from, q.to],
      ['DC-01', 50, 100, '2026-03-27T23:00:00.000Z', '2026-03-29T22:00:00.000Z'], // the clocks change on the 29th
    );
    assert.equal(dayStart('soon'), undefined);
  } finally {
    setTimeZone(null);
  }
});

test('a filter a link names stays chosen before its choices are here, and is escaped', () => {
  const html = filtersForm({ page: 1, asset: '<b>X' }, null);
  assert.match(html, /<option value="&lt;b&gt;X" selected>&lt;b&gt;X<\/option>/);
});
