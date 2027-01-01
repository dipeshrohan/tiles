// The ROI report's Markdown as the API writes it (roi.py's markdown()), to the letter: a document in English
// for those who decide, whatever the page's language.
import { entered, fixed } from './python-text.ts';
import type { RoiReport, RoiPeriod } from './roi.ts';

const NONE = 'not measured';
const n = (v: number | null, digits = 1): string =>
  v === null ? NONE : Number.isInteger(v) && digits ? fixed(v, 0) : fixed(v, digits);
const pct = (v: number | null): string => (v === null ? NONE : `${fixed(v * 100, 0, false)}%`);
const minutes = (s: number | null): string => (s === null ? NONE : `${fixed(s / 60, 0, false)} min`);
// Python's str.split(), for what a field can hold.
const oneLine = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ');
const cell = (text: string): string => oneLine(text).replaceAll('|', '\\|');
const at = (iso: string): string => new Date(iso).toISOString().slice(0, 16).replace('T', ' ');

// What the sample site's own copy says under its title, so that the file can't be taken for a real plant's.
export const MADE_UP =
  '> Sample data: Aldermoor Castings is a made-up die-casting plant. These are not the figures of a real site.';

export function markdown(r: Omit<RoiReport, 'markdown'>): string {
  const { baseline: b, pilot: p } = r.periods;
  const a = r.avoided;
  const i = r.inputs as {
    codes: string[];
    horizon_seconds: number;
    planned_codes: string[];
    planned_stops: unknown[];
    hours_per_stop: number | null;
    hours_source: string | null;
    cost_per_hour: number | null;
    cost_per_scrap: number | null;
    currency: string | null;
  };
  const unit = b.parts !== null ? 'per 1,000 parts' : 'per day';
  const period = (x: RoiPeriod): string =>
    `${at(x.start)} to ${at(x.end)} UTC (${fixed(x.days, 1, false)} days${x.parts === null ? '' : `, ${n(x.parts, 0)} parts`})`;
  const money = (v: number | null): string => (v === null ? NONE : `${fixed(v, 0)} ${i.currency ?? ''}`.trim());
  const each = (v: number): string => `${entered(v)} ${i.currency ?? ''}`.trim();
  const source = i.hours_source ? ` (${oneLine(i.hours_source)})` : '';
  const costs = [
    ...(i.cost_per_hour === null ? [] : [`downtime hours x ${each(i.cost_per_hour)} per hour`]),
    ...(i.cost_per_scrap === null ? [] : [`scrap events x ${each(i.cost_per_scrap)} each`]),
  ];
  const method = [
    ...(i.hours_per_stop === null
      ? []
      : [`- Downtime hours: avoided stops x ${entered(i.hours_per_stop)} h per stop${source}.`]),
    ...(costs.length ? [`- Cost: ${costs.join(', plus ')}.`] : []),
  ];
  const change = (before: number | null, after: number | null): string => {
    if (!before || after === null) return NONE;
    const by = fixed(((after - before) / before) * 100, 0, false);
    return `${by === '0' || by.startsWith('-') ? '' : '+'}${by}%`;
  };
  const counts = (x: RoiPeriod, asset: string): string => {
    const of = x.by_asset.find((y) => y.asset === asset);
    return `${of?.downtime ?? 0} | ${of?.scrap ?? 0}`;
  };
  const warned: [string, (w: RoiPeriod['warnings']) => string][] = [
    ['Stops warned of', (w) => pct(w.recall)],
    ['Warnings followed by a stop', (w) => pct(w.precision)],
    ['False warnings per day', (w) => n(w.false_per_day, 2)],
    ['Median warning time', (w) => minutes(w.median_warning_seconds)],
  ];
  return [
    '# ROI report',
    '',
    `- Baseline: ${period(b)}`,
    `- Pilot: ${period(p)}`,
    `- Downtime codes counted: ${i.codes.join(', ') || 'all'}`,
    `- A warning counts when it starts up to ${Number((i.horizon_seconds / 3600).toPrecision(6))} h before an event`,
    `- Planned downtime left out: codes ${i.planned_codes.join(', ') || 'none'}; ${i.planned_stops.length} planned stops in the periods`,
    '',
    '## Results',
    '',
    '| Measure | Baseline | Pilot | Change |',
    '| --- | --- | --- | --- |',
    ...(
      [
        ['downtime', 'Unplanned stops'],
        ['scrap', 'Scrap events'],
      ] as const
    ).map(([k, label]) => {
      const [before, after] = [b.rates[k], p.rates[k]];
      return `| ${label} ${unit} | ${n(before, 2)} | ${n(after, 2)} | ${change(before, after)} |`;
    }),
    ...warned.map(([label, of]) => `| ${label} | ${of(b.warnings)} | ${of(p.warnings)} | |`),
    '',
    '## Avoided in the pilot period',
    '',
    '| | Avoided |',
    '| --- | --- |',
    `| Unplanned stops | ${n(a.stops)} |`,
    `| Downtime hours | ${n(a.downtime_hours)} |`,
    `| Scrap events | ${n(a.scrap)} |`,
    `| Cost | ${money(a.cost)} |`,
    '',
    '## How each number is made',
    '',
    '- Events are the readings on event signals (Warning performance) with an asset, from the start of each period up to (not including) its end; a reading of 0 or false is not an event.',
    `- Rates are events ${unit}. Avoided is the baseline's rate over the pilot period, less the pilot's count.`,
    ...method,
    "- Warning figures are Warning performance's for the unplanned stops in each period; a period no detector judged has none.",
    '',
    'Counted events:',
    '',
    '| Asset | Baseline stops | Baseline scrap | Pilot stops | Pilot scrap |',
    '| --- | --- | --- | --- | --- |',
    ...r.by_machine.map(({ asset }) => `| ${cell(asset)} | ${counts(b, asset)} | ${counts(p, asset)} |`),
    '',
    '## By machine',
    '',
    "Each machine's baseline rate over the pilot period, less its pilot count, as the totals are made; the rows add up to the totals.",
    '',
    '| Asset | Stops avoided | Downtime hours | Scrap avoided | Cost |',
    '| --- | --- | --- | --- | --- |',
    ...r.by_machine.map(
      ({ asset, avoided: x }) =>
        `| ${cell(asset)} | ${n(x.stops)} | ${n(x.downtime_hours)} | ${n(x.scrap)} | ${money(x.cost)} |`,
    ),
    '',
    '## By model',
    '',
    "Each detector's share of the avoided stops, downtime hours and their cost, in proportion to the pilot's stops its warning came first for. Scrap avoided isn't shared out.",
    '',
    ...(r.by_model.length
      ? [
          '| Detector | Stops warned of | Share | Stops avoided | Downtime hours | Cost |',
          '| --- | --- | --- | --- | --- | --- |',
          ...r.by_model.map(
            (d) =>
              `| ${cell(d.detector)} | ${d.stops_warned} | ${pct(d.share)} | ${n(d.stops)} | ${n(d.downtime_hours)} | ${money(d.cost)} |`,
          ),
        ]
      : ['No detector warned of a stop in the pilot period.']),
    '',
    `Digest (SHA-256 of the inputs, every counted event and the stops each detector warned of first): \`${r.digest}\``,
    '',
  ].join('\n');
}
