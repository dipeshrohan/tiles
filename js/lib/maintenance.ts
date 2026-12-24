// Maintenance history (T13.06): a plant's past maintenance jobs, from its maintenance system's
// work-order export. Which column holds what, and the rows as the jobs the API takes. Pure, no DOM.
// A job keeps the fields below and no other: who did it is a person's name, so a column recognised as
// naming a person is never offered, shown or sent.
import type { MaintenanceJobIn } from './api.ts';
import type { FieldError } from './forms.ts';
import { t, type MessageKey } from './i18n.ts';
import { upTo } from './format.ts';
import { guessTimeFormat, isoTime, isTimeZone, parseNumber, parseTime, type TimeFormat } from './importer.ts';

export type JobField = keyof MaintenanceJobIn;

interface FieldInfo {
  key: MessageKey; // its name on the page
  names: RegExp; // the column's usual names, as `plain` writes them
  max?: number; // characters the API takes
  plain?: true; // no control character, as the API takes it
  needed?: true;
}

// In the order the page shows them.
export const FIELDS: Record<JobField, FieldInfo> = {
  work_order: {
    key: 'maintenance.field.order',
    names: /^((work ?)?order|wo|auftrag|arbeitsauftrag|auftragsnummer)( (no|nr|number|id))?$/,
    max: 64,
    plain: true,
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

export type DecimalMark = '.' | ',';
// The fields that are numbers. How each writes decimals is its own: hours say nothing of the costs.
export const NUMBERS = ['labour_hours', 'parts_cost'] as const;
export type NumberField = (typeof NUMBERS)[number];

// How a column writes decimals: '' until a person says, with what they are asked about.
export interface Decimals {
  mark: DecimalMark | '';
  ask?: string; // a cell that could be thousands or decimals: 1,250 is 1250 or 1.25
  unclear?: Partial<Record<DecimalMark, string>>; // the first such cell by the mark in it, which reads it as decimals
  both?: [string, string]; // or one written with a point and one with a comma
}

export interface JobMapping {
  columns: Partial<Record<JobField, number>>; // a field left out isn't in the file: what Tiles has of it stays
  timeFormat: TimeFormat;
  timeZone: string; // for times without an offset
  decimals: Partial<Record<NumberField, Decimals>>;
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
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2') // completedBy
    .toLowerCase() // i18n-ok
    .replace(/[\s_.-]+/g, ' ');

// Columns that are never offered, shown or sent: those that name a person, and the sample plants' old
// answer key. "Von" and "durch" only after a word for what someone did ("Erledigt von"): "Störung von" is
// from when. A word that is inside another ("Hersteller", "Rauchmelder") counts only on its own.
const ID = '( (name|id|no|nr|user))?$';
const DONE =
  'erledigt|erfasst|erstellt|gemeldet|gepr(ü|ue)ft|bearbeitet|freigegeben|genehmigt|abgeschlossen|angelegt|ge(ä|ae)ndert|beauftragt|angefordert|angenommen|abgenommen|zugewiesen|veranlasst|repariert|behoben|gewartet|quittiert|best(ä|ae)tigt|unterschrieben|beendet|begonnen|geschlossen|er(ö|oe)ffnet|dokumentiert|eingetragen|kontrolliert|(aus|durch)gef(ü|ue)hrt';
const HIDDEN = new RegExp(
  [
    'technician|operator|worker|employee|assign|person|supervisor|responsible|requester|requestor',
    'techniker|mechaniker|elektriker|mitarbeiter|bearbeiter|monteur|handwerker|verantwortlich|zuständig|ansprechpartner|instandhalter|ausf(ü|ue)hrende',
    '(^| )((mechanic|engineer|reporter|originator|fitter|electrician|planner|approver|author|user)s?|melder|erfasser|ersteller)( |$)',
    `( |^|ed|done)by${ID}`,
    `(^| )(${DONE}) (von|durch)${ID}`,
    '^episode$',
  ].join('|'),
);
// What a name ends in when it is a thing or a number, whoever it belongs to: "Assigned asset", "Technician hours".
const THING =
  /(^| )(hours|hrs|asset|machine|equipment|station|cent(re|er)|status)( (id|no|nr|number|code))?$|(stunden|anlage|maschine|gerät|station|status|kostenstelle|arbeitsplatz)( (id|nr|nummer|code))?$/;
export function isHidden(column: string): boolean {
  const name = plain(column)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return HIDDEN.test(name) && !THING.test(name);
}

const CURRENCY = /[\s_([]([a-z]{3})[)\]]?$/i;
const SIGNS: Readonly<Record<string, string>> = { '€': 'EUR', '£': 'GBP' };
const isCurrency = (code: string): boolean => /^[A-Z]{3}$/.test(code);
const CODES = 'currency' as const;
// Whether three letters at a column's end are a currency: "Parts cost net" names none. ALL is Albania's
// lek, but on a column of costs an English word.
const known = (code: string): string => (code !== 'ALL' && Intl.supportedValuesOf(CODES).includes(code) ? code : '');

// The currency a cost column's name ends in ("parts_cost_eur", "Parts cost [CHF]"), and the name without it.
function costColumn(name: string): { name: string; currency: string } {
  const sign = Object.keys(SIGNS).find((s) => name.includes(s));
  if (sign) return { name: name.replace(/[\s([]*[€£][)\]]*/, ''), currency: SIGNS[sign] ?? '' };
  const m = CURRENCY.exec(name.trim());
  return m?.[1] ? { name: name.trim().slice(0, m.index), currency: known(m[1].toUpperCase()) } : { name, currency: '' };
}

// A number with its thousands grouped or not: 1,250.50 or 1 250.50 with a decimal point, 1.250,50 with a
// comma. Null when it isn't one written so.
const GROUPED = {
  '.': /^[+-]?[1-9]\d{0,2}([,\s'’])\d{3}(\1\d{3})*(\.\d*)?$/,
  ',': /^[+-]?[1-9]\d{0,2}([.\s'’])\d{3}(\1\d{3})*(,\d*)?$/,
};
const GROUPS = { '.': /[,\s'’]/g, ',': /[.\s'’]/g };
export function readNumber(cell: string, decimal: DecimalMark | ''): number | null {
  if (!decimal) return null;
  const s = cell.trim();
  return parseNumber(GROUPED[decimal].test(s) ? s.replace(GROUPS[decimal], '') : s, decimal === ',');
}

// How a column writes decimals, by its cells that read one way only. Someone must say when there are none
// and a cell could be either (1,250), when they disagree, and when the mark they settle would read a cell
// as three decimals, which may be thousands written with a stray 12,5 beside them. (A negative number is
// never imported, so it isn't what to ask about.)
export function decimalsOf(rows: string[][], column: number | undefined): Decimals {
  const sure: Partial<Record<DecimalMark, string>> = {};
  const unclear: Partial<Record<DecimalMark, string>> = {}; // by the mark in it
  if (column !== undefined)
    for (const row of rows) {
      const cell = (row[column] ?? '').trim();
      const [point, comma] = [readNumber(cell, '.'), readNumber(cell, ',')];
      if (point === comma) continue; // the same either way, or not a number at all
      if (comma === null) sure['.'] ??= cell;
      else if (point === null) sure[','] ??= cell;
      else if (point >= 0) unclear[cell.includes('.') ? '.' : ','] ??= cell;
    }
  if (sure['.'] !== undefined && sure[','] !== undefined) return { mark: '', both: [sure['.'], sure[',']], unclear };
  const mark = sure['.'] !== undefined ? '.' : sure[','] !== undefined ? ',' : null;
  const ask = mark ? unclear[mark] : (unclear['.'] ?? unclear[',']);
  return ask === undefined ? { mark: mark ?? '.', unclear } : { mark: '', ask, unclear };
}

// A cell as the number it is with this mark, said so that it can't be taken for the other: 1250, 1.25.
export function asNumber(cell: string, mark: DecimalMark): string {
  const n = readNumber(cell, mark) ?? NaN;
  return Number.isInteger(n) ? String(n) : upTo(n, 6);
}
export const decimalField = (f: NumberField): string => `decimal_${f}`; // its name in the form

// The currency the costs' column names, or ''.
export const currencyOf = (header: string[], column: number | undefined): string =>
  column === undefined ? '' : costColumn(header[column] ?? '').currency;

// The column for each field, by its name; and the times' format, by the reported ones.
export function suggestJobs(header: string[], rows: string[][], timeZone: string): JobMapping {
  const columns: JobMapping['columns'] = {};
  for (const f of JOB_FIELDS) {
    const i = header.findIndex(
      (h) => !isHidden(h) && FIELDS[f].names.test(plain(f === 'parts_cost' ? costColumn(h).name : h)),
    );
    if (i >= 0) columns[f] = i;
  }
  const sample = rows.slice(0, 50);
  const cells = (f: JobField): string[] => sample.map((r) => r[columns[f] ?? -1] ?? '');
  return {
    columns,
    timeFormat: guessTimeFormat(TIMES.flatMap(cells)) ?? 'iso',
    timeZone,
    decimals: Object.fromEntries(NUMBERS.map((f) => [f, decimalsOf(rows, columns[f])])),
    currency: currencyOf(header, columns.parts_cost),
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
  for (const f of NUMBERS) {
    const d = m.decimals[f];
    if (m.columns[f] === undefined || d?.mark) continue;
    const [point = '', comma = ''] = d?.both ?? [];
    const cell = d?.ask ?? '';
    problems.push({
      name: decimalField(f),
      message: d?.both
        ? t('maintenance.problem.bothDecimals', { point, comma })
        : t('maintenance.problem.decimal', { cell, point: asNumber(cell, '.'), comma: asNumber(cell, ',') }),
    });
  }
  return problems;
}

const emptyStats = (): JobStats => ({ rows: 0, jobs: 0, first: null, last: null, skipped: {}, examples: [] });

// A cell's time, ISO 8601 in UTC, or null when it isn't one the API takes. Kept for the file while its
// format and zone stay: reading times in a zone takes nearly all of a pass over a large file, and the
// page makes one at every choice.
const timesRead = new WeakMap<string[][], { as: string; times: Map<string, string | null> }>();
function timesOf(rows: string[][], { timeFormat, timeZone }: JobMapping): (cell: string) => string | null {
  const as = `${timeFormat} ${timeZone}`;
  let kept = timesRead.get(rows);
  if (kept?.as !== as) timesRead.set(rows, (kept = { as, times: new Map() }));
  const { times } = kept;
  return (cell) => {
    let time = times.get(cell);
    if (time === undefined) {
      const at = parseTime(cell, timeFormat, timeZone);
      time = at === null || at < YEARS[0] || at >= YEARS[1] ? null : isoTime(at);
      times.set(cell, time);
    }
    return time;
  };
}

// The rows (without the header) as jobs, in file order. A row that can't be read whole is skipped and
// counted in `stats`; of an order number the file has twice, the first stays.
export function* maintenanceJobs(
  rows: string[][],
  m: JobMapping,
  stats: JobStats = emptyStats(),
): Generator<MaintenanceJobIn, JobStats> {
  const seen = new Set<string>();
  const timeOf = timesOf(rows, m);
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
      const { key, max, needed, plain: noControls } = FIELDS[f];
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
        const at = timeOf(cell);
        if (at === null) {
          skip(line, 'importer.skip.unreadableTime', quoted);
          continue rows;
        }
        job[f] = at;
      } else if (max === undefined) {
        const n = readNumber(cell, m.decimals[f as NumberField]?.mark ?? '');
        if (n === null || n < 0 || n > 1e12) {
          skip(line, 'importer.skip.notNumber', quoted);
          continue rows;
        }
        job[f] = n;
      } else {
        // The API counts characters, not the halves of an emoji.
        if ([...cell].length > max || cell.includes('\0') || (noControls && /\p{Cc}/u.test(cell))) {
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
