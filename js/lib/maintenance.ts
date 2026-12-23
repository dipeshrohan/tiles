// Maintenance history (T13.06): a plant's past maintenance jobs, from its maintenance system's
// work-order export. Which column holds what, and the rows as the jobs the API takes. Pure, no DOM.
// A job keeps the fields below and no other: who did it is a person's name, so such a column is never
// offered, shown or sent.
import type { MaintenanceJobIn } from './api.ts';
import type { FieldError } from './forms.ts';
import { t, type MessageKey } from './i18n.ts';
import { guessTimeFormat, isoTime, isTimeZone, parseNumber, parseTime, type TimeFormat } from './importer.ts';

export type JobField = keyof MaintenanceJobIn;

interface FieldInfo {
  key: MessageKey; // its name on the page
  names: RegExp; // the column's usual names, as `plain` writes them
  max?: number; // characters the API takes
  needed?: true;
}

// In the order the page shows them.
export const FIELDS: Record<JobField, FieldInfo> = {
  work_order: {
    key: 'maintenance.field.order',
    names: /^((work ?)?order|wo|auftrag|arbeitsauftrag|auftragsnummer)( (no|nr|number|id))?$/,
    max: 64,
    needed: true,
  },
  type: { key: 'maintenance.field.type', names: /^((work )?(order )?type|auftragsart|art)$/, max: 64, needed: true },
  asset: {
    key: 'maintenance.field.asset',
    names: /^(asset|machine|equipment|anlage|maschine|equipment (no|id))$/,
    max: 100,
    needed: true,
  },
  reported_at: {
    key: 'maintenance.field.reported',
    names: /^(reported|created|raised|gemeldet|erstellt)( (at|on|am|date))?$/,
    needed: true,
  },
  started_at: { key: 'maintenance.field.started', names: /^(started|start|begonnen|beginn)( (at|on|am|date))?$/ },
  finished_at: {
    key: 'maintenance.field.finished',
    names: /^(finished|completed|closed|end|ended|ende|beendet)( (at|on|am|date))?$/,
  },
  component: { key: 'maintenance.field.component', names: /^(component|assembly|komponente|baugruppe)$/, max: 200 },
  code: { key: 'maintenance.field.code', names: /^((failure |reason |fault |schadens|stör)?code)$/, max: 64 },
  labour_hours: { key: 'maintenance.field.hours', names: /^(((labou?r|working|man) ?)?hours|(arbeits)?stunden)$/ },
  parts: { key: 'maintenance.field.parts', names: /^((spare )?parts|(ersatz)?teile)$/, max: 1000 },
  parts_cost: { key: 'maintenance.field.cost', names: /^((parts|materials?) costs?|(teile|material)kosten)$/ },
  description: {
    key: 'maintenance.field.description',
    names: /^(description|text|beschreibung|kurztext)$/,
    max: 4000,
  },
};
export const JOB_FIELDS = Object.keys(FIELDS) as JobField[];
const TIMES: readonly JobField[] = ['reported_at', 'started_at', 'finished_at'];

export interface JobMapping {
  columns: Partial<Record<JobField, number>>; // a field left out isn't in the file: what Tiles has of it stays
  timeFormat: TimeFormat;
  timeZone: string; // for times without an offset
  decimalComma: boolean;
  currency: string; // of the parts costs, ISO 4217; '' until someone says
}

export interface JobStats {
  rows: number;
  jobs: number;
  first: string | null; // when the earliest and the latest were reported, ISO 8601, UTC
  last: string | null;
  skipped: Record<string, number>;
  examples: { row: number; message: string }[];
}

const MAX_EXAMPLES = 5;
// The years the API takes: a date read in the wrong format is skipped, not stored.
const YEARS: readonly [number, number] = [Date.UTC(1900, 0), Date.UTC(2200, 0)];

const plain = (name: string): string =>
  name
    .trim()
    .toLowerCase() // i18n-ok
    .replace(/[\s_.-]+/g, ' ');

// Columns that are never offered, shown or sent: people, and the sample plants' old answer key.
const HIDDEN =
  /technician|mechanic|engineer|operator|worker|employee|assigned|performed by|done by|reported by|created by|person|techniker|mitarbeiter|bearbeiter|monteur|^episode$/;
export const isHidden = (column: string): boolean => HIDDEN.test(plain(column));

const CURRENCY = /[\s_([]([a-z]{3})[)\]]?$/i;
const SIGNS: Readonly<Record<string, string>> = { '€': 'EUR', '£': 'GBP' };
const isCurrency = (code: string): boolean => /^[A-Z]{3}$/.test(code);

// The currency a cost column's name ends in ("parts_cost_eur", "Parts cost [CHF]"), and the name without it.
function costColumn(name: string): { name: string; currency: string } {
  const sign = Object.keys(SIGNS).find((s) => name.includes(s));
  if (sign) return { name: name.replace(/[\s([]*[€£][)\]]*/, ''), currency: SIGNS[sign] ?? '' };
  const m = CURRENCY.exec(name.trim());
  return m?.[1] ? { name: name.trim().slice(0, m.index), currency: m[1].toUpperCase() } : { name, currency: '' };
}

// The column for each field, by its name; and the times' format, by the reported ones.
export function suggestJobs(header: string[], rows: string[][], timeZone: string): JobMapping {
  const columns: JobMapping['columns'] = {};
  let currency = '';
  for (const f of JOB_FIELDS) {
    const i = header.findIndex(
      (h) => !isHidden(h) && FIELDS[f].names.test(plain(f === 'parts_cost' ? costColumn(h).name : h)),
    );
    if (i < 0) continue;
    columns[f] = i;
    if (f === 'parts_cost') currency = costColumn(header[i] ?? '').currency;
  }
  const sample = rows.slice(0, 50);
  const cells = (f: JobField): string[] => sample.map((r) => r[columns[f] ?? -1] ?? '');
  return {
    columns,
    timeFormat: guessTimeFormat(TIMES.flatMap(cells)) ?? 'iso',
    timeZone,
    decimalComma: [...cells('labour_hours'), ...cells('parts_cost')].some((c) => /^\d+,\d+$/.test(c.trim())),
    currency,
  };
}

// Whether a file reads as a maintenance system's export rather than readings.
export function looksLikeJobs(header: string[]): boolean {
  const { columns } = suggestJobs(header, [], 'UTC');
  return columns.work_order !== undefined && columns.asset !== undefined && columns.reported_at !== undefined;
}

// What is wrong with the mapping, each by its field of the form.
export function jobProblems(m: JobMapping): FieldError[] {
  const problems: FieldError[] = JOB_FIELDS.filter((f) => FIELDS[f].needed && m.columns[f] === undefined).map((f) => ({
    name: f,
    message: t('maintenance.problem.needed'),
  }));
  const taken = new Set<number>();
  for (const f of JOB_FIELDS) {
    const i = m.columns[f];
    if (i !== undefined && taken.has(i)) problems.push({ name: f, message: t('maintenance.problem.twice') });
    if (i !== undefined) taken.add(i);
  }
  if (!isTimeZone(m.timeZone))
    problems.push({ name: 'timeZone', message: t('importer.problem.timeZone', { zone: m.timeZone }) });
  if (m.columns.parts_cost !== undefined && !isCurrency(m.currency))
    problems.push({ name: 'currency', message: t('maintenance.problem.currency') });
  return problems;
}

const emptyStats = (): JobStats => ({ rows: 0, jobs: 0, first: null, last: null, skipped: {}, examples: [] });

// The rows (without the header) as jobs, in file order. A row that can't be read whole is skipped and
// counted in `stats`; of an order number the file has twice, the first stays.
export function* maintenanceJobs(
  rows: string[][],
  m: JobMapping,
  stats: JobStats = emptyStats(),
): Generator<MaintenanceJobIn, JobStats> {
  const seen = new Set<string>();
  const skip = (line: number, reason: MessageKey, detail: string): void => {
    const why = t(reason);
    stats.skipped[why] = (stats.skipped[why] ?? 0) + 1;
    if (stats.examples.length < MAX_EXAMPLES)
      stats.examples.push({ row: line, message: t('importer.skip.example', { reason: why, detail }) });
  };
  rows: for (const [r, row] of rows.entries()) {
    const line = r + 2; // the header is line 1
    stats.rows++;
    const job: Partial<Record<JobField, string | number | null>> = {};
    for (const f of JOB_FIELDS) {
      const i = m.columns[f];
      if (i === undefined) continue;
      const { key, max, needed } = FIELDS[f];
      const cell = (row[i] ?? '').trim();
      if (!cell) {
        if (needed) {
          skip(line, 'maintenance.skip.missing', t(key));
          continue rows;
        }
        job[f] = null; // empty in the file: empty in Tiles, never guessed
        continue;
      }
      const quoted = t('importer.quoted', { text: cell.slice(0, 40) });
      if (TIMES.includes(f)) {
        const at = parseTime(cell, m.timeFormat, m.timeZone);
        if (at === null || at < YEARS[0] || at >= YEARS[1]) {
          skip(line, 'importer.skip.unreadableTime', quoted);
          continue rows;
        }
        job[f] = isoTime(at);
      } else if (max === undefined) {
        const n = parseNumber(cell, m.decimalComma);
        if (n === null || n < 0 || n > 1e12) {
          skip(line, 'importer.skip.notNumber', quoted);
          continue rows;
        }
        job[f] = n;
      } else {
        // The API counts characters, not the halves of an emoji.
        if ([...cell].length > max || cell.includes('\0')) {
          skip(line, 'importer.skip.badText', t(key));
          continue rows;
        }
        job[f] = cell;
      }
    }
    const { work_order: order, reported_at: at } = job as unknown as MaintenanceJobIn;
    if (seen.has(order)) {
      skip(line, 'maintenance.skip.twice', order);
      continue;
    }
    seen.add(order);
    stats.jobs++;
    if (stats.first === null || at < stats.first) stats.first = at;
    if (stats.last === null || at > stats.last) stats.last = at;
    yield job as unknown as MaintenanceJobIn;
  }
  return stats;
}

// One pass without keeping the jobs: what an import would send.
export function summarizeJobs(rows: string[][], m: JobMapping): JobStats {
  const stats = emptyStats();
  for (const _ of maintenanceJobs(rows, m, stats)) void _;
  return stats;
}
