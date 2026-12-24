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
  const people =
    'technician,Assigned to,Assignee,Performed By,Completed by,completedBy,CLOSED_BY,Closed by (name),Executed by,' +
    'Requested by,reported_by,Hours approved by,Techniker,Bearbeiter,Erledigt von,erledigtVon,Ausgeführt von,Gemeldet von,' +
    'Verantwortlich,Verantwortlicher,Handwerker,Mechaniker,Mechanics,Engineers,Erledigt durch,Gemeldet durch,episode,' +
    'Ausgeführt durch,Durchgefuehrt von,Geprüft von,Erfasst von (Name),Erstellt von,Bearbeitet von,Freigegeben von,' +
    'Reporter,reporterName,Originator,Fitter,Electrician,Planner,Approver,Author,Ausführender,Melder,Erfasser,' +
    'Ersteller,Ansprechpartner,Instandhalter,Machine operator,User,User name,Asset responsible';
  for (const h of people.split(',')) assert.equal(isHidden(h), true, h);
  const things =
    'reported,component,order_type,code,Technician hours,Technician (hours),Technikerstunden,Mechanical component,' +
    'Engineering code,Datum von,Gültig von,Beginn von,Start von,Standby,Completed,Closed at,' +
    'Störung von,Ausfall von,Stillstand von,Assigned asset,assigned_machine_no,Assigned equipment,Operator station,' +
    'Responsible cost centre,Responsible cost center,User status,Zuständige Anlage,Verantwortliche Kostenstelle,' +
    'Zuständige Maschine,Bearbeiterstatus,Hersteller,Rauchmelder,Authority,Tech,Owner,Name';
  for (const h of things.split(',')) assert.equal(isHidden(h), false, h);
  // Its machine column by that name is found once it is chosen, so the file can be imported.
  const only = ['work_order', 'type', 'Assigned asset', 'reported'];
  assert.match(jobForm(only, suggestJobs(only, [], 'UTC'), []), /name="asset".*<option value="2">Assigned asset</s);
  const header = [...HEADER, 'episode'];
  const rows = [[...ROW, 'E-7']];
  const m = suggestJobs(header, rows, 'UTC');
  const shown = jobForm(header, m, []) + jobPreview(header, rows, m);
  assert.doesNotMatch(shown, /technician|episode|A\. Person|E-7/);
  assert.match(shown, /WO-1/);
  assert.match(
    jobSummary(header, rows, m),
    /Columns left out: technician, episode\. A column Tiles recognises as naming a person is never/,
  );
});

test('columns are found in German, with a currency in brackets, decimal commas and day-first times', () => {
  const header = ['Auftragsnummer', 'Auftragsart', 'Anlage', 'Gemeldet am', 'Arbeitsstunden', 'Teilekosten [CHF]'];
  const rows = [['4711', 'Störung', 'DC-01', '01.03.2026 08:00', '1,5', '12,40']];
  assert.equal(looksLikeJobs(header) && mayBeJobs(header), true);
  const m = suggestJobs(header, rows, 'Europe/Berlin');
  assert.deepEqual(
    [m.timeFormat, m.decimals.labour_hours.mark, m.decimals.parts_cost.mark, m.currency],
    ['dmy', ',', ',', 'CHF'],
  );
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
  // Three letters that are no currency say nothing: the column is found, and the currency asked for.
  for (const name of ['parts_cost', 'Parts cost net', 'Materialkosten ist', 'Parts cost all']) {
    const costs = suggestJobs([name], [], 'UTC');
    assert.deepEqual([costs.columns.parts_cost, costs.currency], [0, ''], name);
    assert.deepEqual(jobProblems(costs).filter((p) => p.name === 'currency').length, 1);
  }
});

// The costs of a file as an import would send them, or what must be chosen first. Its hours say nothing.
function numbers(costs, hours = []) {
  const rows = costs.map((c, i) =>
    row({ work_order: `WO-${i}`, parts_cost_eur: c, labour_hours: hours[i] ?? '1', reported: '2026-03-01T08:00:00Z' }),
  );
  const m = suggestJobs(HEADER, rows, 'UTC');
  const problems = jobProblems(m);
  return problems.length
    ? problems.map((p) => `${p.name}: ${p.message}`)
    : [...maintenanceJobs(rows, m)].map((j) => j.parts_cost);
}

test('grouped thousands are read when the column settles which mark is the decimal one', () => {
  assert.deepEqual(numbers(['1,250.50', '1,250', '350']), [1250.5, 1250, 350]); // both marks
  assert.deepEqual(numbers(['1.250,50', '1.250', '350']), [1250.5, 1250, 350]);
  assert.deepEqual(numbers(['1,250,000', '1,250']), [1250000, 1250]); // repeated groups
  assert.deepEqual(numbers(['1.250.000', '1.250']), [1250000, 1250]);
  assert.deepEqual(numbers(['1,25', '1.250']), [1.25, 1250]); // a group that isn't three digits
  assert.deepEqual(numbers(['12.50', '1,250']), [12.5, 1250]);
  assert.deepEqual(numbers(['0,125']), [0.125]); // no group starts with 0
  assert.deepEqual(numbers(['0.125']), [0.125]);
  assert.deepEqual(numbers(['1250,500']), [1250.5]); // or has four digits
  assert.deepEqual(numbers(['1 250,50', "1'250,50", '1\u00a0250,50']), [1250.5, 1250.5, 1250.5]);
  assert.deepEqual(numbers(['1 250', '350']), [1250, 350]);
  assert.deepEqual(numbers(['12.4', '1,25,000']), [12.4]); // not grouped in threes: skipped, never guessed
});

test('what settles a column may stand far down in it', () => {
  const many = (cell) => Array.from({ length: 60 }, () => cell);
  assert.deepEqual(numbers([...many('1,250'), '12.50']).slice(-2), [1250, 12.5]);
  assert.deepEqual(numbers([...many('350'), '12,5']).slice(-2), [350, 12.5]);
  assert.deepEqual(numbers([...many('350'), '1,250']), [
    'decimal_parts_cost: “1,250” could be 1250 or 1.25. Choose which.',
  ]);
});

test('a number that reads two ways is never guessed: a person says how its column writes decimals', () => {
  const which = ['decimal_parts_cost: “1,250” could be 1250 or 1.25. Choose which.'];
  assert.deepEqual(numbers(['1,250', '350']), which);
  assert.deepEqual(numbers(['1.250']), ['decimal_parts_cost: “1.250” could be 1.25 or 1250. Choose which.']);
  // A stray comma settles nothing for what may be thousands beside it: three decimals are confirmed.
  assert.deepEqual(numbers(['1,250', '2,400', '12,5']), which);
  assert.deepEqual(numbers(['12.5', '1.250']), ['decimal_parts_cost: “1.250” could be 1.25 or 1250. Choose which.']);
  // The hours say nothing of the costs, either way.
  assert.deepEqual(numbers(['1,250'], ['0,5']), which);
  assert.deepEqual(numbers(['1,250'], ['0.5']), which);
  assert.deepEqual(numbers(['12.50'], ['0,5']), [12.5]);
  // A column that contradicts itself says that, not the other.
  assert.deepEqual(numbers(['12,5', '1.5']), [
    'decimal_parts_cost: “1.5” has a decimal point and “12,5” a decimal comma. Choose one; rows with the other are skipped.',
  ]);
  const rows = [
    row({ parts_cost_eur: '1,250', labour_hours: '0,5' }),
    row({ work_order: 'WO-2', parts_cost_eur: '1,250.5' }),
  ];
  const m = suggestJobs(HEADER, [rows[0]], 'UTC');
  assert.deepEqual([...maintenanceJobs(rows, m)], []); // nor sent if it came to that
  const form = jobForm(HEADER, m, []);
  assert.match(
    form,
    /name="decimal_parts_cost".*<option value="" selected>Choose<.*“1,250” is 1250<.*“1,250” is 1\.25</s,
  );
  assert.match(form, /name="decimal_labour_hours".*<option value="," selected>Comma/s);
  // The preview shows each number as it is read, or that it isn't one.
  const as = (mark) => ({ ...m, decimals: { ...m.decimals, parts_cost: { mark } } });
  assert.match(jobPreview(HEADER, rows, as('.')), /1,250<.*1,250\.5</s);
  assert.match(jobPreview(HEADER, rows, as(',')), /1\.25<.*not a number: 1,250\.5</s);
  // A column that isn't there has nothing to say.
  const without = { ...m, columns: { ...m.columns, parts_cost: undefined } };
  assert.deepEqual(jobProblems(without), []);
  assert.doesNotMatch(jobForm(HEADER, without, []), /decimal_parts_cost/);
});

test('no number is read as three decimals before a person was shown one, whatever the column holds', () => {
  const kinds = ['1,250', '1.250', '2,400', '-3.125', '12,5', '12.5', '350', '0,125', '0.125', '1.250,5', '1,250.5'];
  kinds.push('1,250,000', '1.250.000', '1 250', '1250,125', '', 'n/a');
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let seen = 0;
  for (let i = 0; i < 3000; i++) {
    const cells = Array.from({ length: 1 + random(5) }, () => kinds[random(kinds.length)]);
    const rows = cells.map((c, n) => row({ work_order: `WO-${n}`, parts_cost_eur: c, labour_hours: '' }));
    const m = suggestJobs(HEADER, rows, 'UTC');
    const { mark } = m.decimals.parts_cost;
    const form = jobForm(HEADER, m, []).split('name="decimal_parts_cost"')[1].split('</select>')[0];
    for (const chosen of ['.', ',']) {
      const read = [
        ...maintenanceJobs(rows, {
          ...m,
          decimals: { ...m.decimals, parts_cost: { ...m.decimals.parts_cost, mark: chosen } },
        }),
      ];
      // Those that the other mark reads as thousands, sent as three decimals.
      const risky = read.filter((j) => {
        const cell = cells[Number(j.work_order.slice(3))];
        return /^-?[1-9]\d{0,2}[.,]\d{3}$/.test(cell) && Math.abs(j.parts_cost) < 1000;
      });
      if (!risky.length) continue;
      seen++;
      assert.notEqual(mark, chosen, `${cells.join(' | ')}: settled without asking`);
      const option = new RegExp(`<option value="\\${chosen}"[^>]*>“([^”]*)” is (-?[\\d.]+)<`).exec(form);
      assert.ok(
        option && risky.some((j) => j.parts_cost === Number(option[2])) && cells.includes(option[1]),
        `${cells.join(' | ')} as ${chosen}: ${form}`,
      );
    }
  }
  assert.ok(seen > 1000, String(seen));
});

test('times are read again only when their format or zone changes', () => {
  const reads = []; // each time worked out
  const rows = [row({ reported: '2026-03-01 08:00' })];
  const m = suggestJobs(HEADER, rows, 'Europe/Berlin');
  const parse = Date.UTC;
  const first = (zone) => {
    Date.UTC = (...a) => (reads.push(1), parse(...a));
    try {
      return summarizeJobs(rows, { ...m, timeZone: zone }).first;
    } finally {
      Date.UTC = parse;
    }
  };
  assert.equal(first('Europe/Berlin'), '2026-03-01T07:00:00.000000Z');
  const once = reads.length;
  assert.ok(once > 0);
  assert.equal(first('Europe/Berlin'), '2026-03-01T07:00:00.000000Z');
  assert.equal(reads.length, once);
  assert.equal(first('UTC'), '2026-03-01T08:00:00.000000Z');
  assert.ok(reads.length > once);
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
    row({ work_order: 'WO\x01' }),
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
    'text too long or not plain': 2,
  });
  assert.deepEqual(stats.examples[0], { row: 3, message: 'with an order number already in the file: WO-1' });
  assert.match(jobSummary(HEADER, rows, m), /2 jobs in 10 rows, reported from 1 Mar 2026/);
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
