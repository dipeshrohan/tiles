// What the sample site works out for the Plant page (js/lib/sample-floor.ts) against the API's own answers:
// every place's coverage and remaining life, the timelines of the machines with readings and of one
// without, the correlation finder over each batch table, how its warnings did, and the past maintenance jobs, searched and narrowed. Part of `node scripts/sample-site.js --check`, on the site the parts were recorded from.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HIERARCHY } from '../js/lib/ontology.ts';
import { sampleSite } from '../js/lib/sample-site.ts';

const DAY = 24 * 3_600_000;
const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

// Where two answers differ, or ''. Times are written in two ways, and a model's outputs differ in their
// last digits.
export function difference(a, b, at = '') {
  if (a === b) return '';
  if (typeof a === 'number' && typeof b === 'number')
    return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)) ? '' : `${at}: ${a}, not ${b}`;
  if (typeof a === 'string' && typeof b === 'string' && /^\d{4}-\d\d-\d\dT/.test(a) && Date.parse(a) === Date.parse(b))
    return '';
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) && a.length !== b.length) return `${at}: ${a.length} of them, not ${b.length}`;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference(a[key], b[key], `${at}.${key}`);
      if (found) return found;
    }
    return '';
  }
  return `${at}: ${JSON.stringify(a)}, not ${JSON.stringify(b)}`;
}

const TIMES = /"(\d{4}-\d\d-\d\dT[^"]+)"/g;

// `ask(path, body)` asks the site the parts were recorded from, whose times are moved on by `ms` from the
// plant's own (whose readings end at `end`), and whose ids are the recording's by `names`; `parts` are the recorded parts.
export async function wrong(ask, { ms, names }, end, parts) {
  const window = (globalThis.window ??= {});
  new Function('window', readFileSync(join(import.meta.dirname, '../js/messages-en.js'), 'utf8'))(window);
  const site = await sampleSite({
    now: () => end + 3_600_000, // no week later: the times are the plant's own
    user: () => ({ name: 'Demo', email: 'demo@example.com' }),
    part: (name) => Promise.resolve(parts[name]),
  });
  const own = (answer) =>
    JSON.parse(
      JSON.stringify(answer)
        .replace(UUID, (id) => names.get(id) ?? id)
        .replace(TIMES, (_, at) => JSON.stringify(new Date(Date.parse(at) - ms))),
    );
  // The next planned stop is the next after now, which is another there than here: test/sample-floor.test.js
  // has it.
  const still = (life) => ({
    ...life,
    components: life.components.map((c) => ({ ...c, window: null, window_safe: null })),
  });
  const all = (answer) => answer;
  const asks = Object.values(site.graph.nodes)
    .filter((n) => HIERARCHY.includes(n.type))
    .flatMap((n) => [
      ['coverage', { place: n.id }, all],
      ['remaining-life', { place: n.id }, still],
    ]);
  const { machines } = parts.floor;
  for (const m of [...machines.filter((m) => m.signals > 0), machines.find((m) => m.signals === 0)])
    for (const days of [1, 7]) asks.push(['timeline', { machine: m.id, from: end - days * DAY, to: end }, all]);
  // The past maintenance jobs, narrowed each way the page can.
  const [{ asset }] = machines.filter((m) => m.signals > 0);
  const { types, components, codes } = parts.maintenance.choices;
  asks.push(['maintenance-jobs/choices', {}, all]);
  for (const q of [
    { offset: 50 },
    { asset },
    { type: types[0], component: components[0] },
    { code: codes[0], limit: 200 },
    { q: 'plunger', from: end - 60 * DAY, to: end - 30 * DAY },
  ])
    asks.push(['maintenance-jobs', q, all]);
  const found = [];
  for (const [area, q, of] of asks) {
    const path = (moved) =>
      `${area}?${new URLSearchParams(
        Object.entries(q).map(([k, v]) => [k, v > 1e9 ? new Date(v + moved).toISOString() : v]),
      )}`;
    const [theirs, res] = await Promise.all([ask(path(ms)), site.fetch(`sample:/sites/${site.site.id}/${path(0)}`)]);
    const differs = difference(of(own(theirs)), res.ok ? of(await res.json()) : await res.text(), path(0));
    if (differs) found.push(differs);
  }
  // The batch tables: their times are the plant's own on both, and a month's name is the sample's own.
  const post = async (path, body) => {
    const res = await site.fetch(`sample:/sites/${site.site.id}/${path}`, { method: body ? 'POST' : 'GET', body });
    return res.ok ? res.json() : res.text();
  };
  const theirId = new Map([...names].map(([id, own]) => [own, id]));
  for (const d of parts.plant.tables) {
    const split = d.splits[0] === 'result' ? 'defect' : d.splits[0];
    const numbers = d.columns.filter((c) => c.kind === 'number').map((c) => c.name);
    const questions = [
      { outcome: 'result', ng_values: ['NG'] },
      { outcome: 'result', ng_values: ['NG'], split },
      { outcome: 'defect', ng_values: ['POR', 'GP'], variables: numbers.slice(0, 15) },
      { outcome: 'xray_grade', ng_values: [3, 4], split: 'result' },
      { outcome: 'result', ng_values: ['none such'] }, // nothing found: its hints
      { outcome: 'result', ng_values: ['NG'], split: 'shot_id' }, // refused
      { outcome: 'result' }, // refused
    ].map((q) => JSON.stringify(q));
    for (const body of [undefined, ...questions]) {
      const path = (id) => `datasets/${id}${body ? '/correlate' : ''}`;
      const [theirs, ours] = await Promise.all([
        ask(path(theirId.get(d.id)), body).catch(String),
        post(path(d.id), body),
      ]);
      const whole = { id: 0, name: 0, created_at: 0 };
      asks.push(path(d.id));
      const code = (said) => /"code":"([^"]+)"/.exec(said)?.[1] ?? said;
      const differs =
        typeof theirs === 'string' || typeof ours === 'string'
          ? difference(code(String(theirs)), code(String(ours)))
          : difference({ ...theirs, ...whole }, { ...ours, ...whole });
      if (differs) found.push(`${d.name} ${body ?? ''}${differs}`);
    }
  }
  // How its warnings did: the API counts back from now, so it is asked for the plant's last days and as many
  // as have gone by since, and the sample from where the API began. The first two are what the page opens with.
  const WATCHED = ['DT-HYD', 'DT-FUR', 'DT-DIE'];
  for (const [days, hours, codes, caught] of [
    [30, 336, WATCHED, [4, 4]],
    [90, 336, WATCHED, [7, 11]],
    [30, 8, []],
  ]) {
    const path = (n) =>
      `performance?${new URLSearchParams([['days', n], ['horizon_hours', hours], ...codes.map((c) => ['codes', c])])}`;
    const theirs = own(await ask(path((Date.now() - ms - end) / DAY + days)));
    const ours = await post(path((end - Date.parse(theirs.start)) / DAY));
    asks.push(path(days));
    // To now there, to the last reading here: and so the false warnings a day.
    const shown = (r) => ({ ...r, end: 0, totals: { ...r.totals, false_per_day: 0 } });
    const differs = difference(shown(theirs), shown(ours));
    if (differs) found.push(`${path(days)}${differs}`);
    const { totals } = theirs;
    if (caught && difference([totals.caught, totals.events], caught))
      found.push(`${path(days)}: ${totals.caught} of ${totals.events} events warned of, not ${caught.join(' of ')}`);
  }
  // The ROI report over the plant's last 30 days against the 90 before, with the codes and without: each
  // number, and the document's (its times are this recording's, and so is its digest: test/sample-roi.test.js).
  const words = (text) =>
    text
      .replace(/^> .*\n\n/m, '')
      .replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '')
      .replace(/`[0-9a-f]{64}`/, '');
  for (const codes of [WATCHED, []]) {
    const body = (moved) => {
      const at = (days) => new Date(end - days * DAY + moved).toISOString();
      return JSON.stringify({
        ...{ baseline_start: at(120), baseline_end: at(30), pilot_start: at(30), pilot_end: at(0) },
        ...{ horizon_hours: 336, codes, hours_per_stop: 0.75, hours_source: null, cost_per_hour: 2000 },
        ...{ cost_per_scrap: 30, currency: 'EUR', baseline_parts: null, pilot_parts: null },
      });
    };
    const [theirs, ours] = [own(await ask('roi', body(ms))), await post('roi', body(0))];
    asks.push('roi');
    const shown = (r) => ({
      ...{ ...r, digest: '', markdown: words(r.markdown) },
      inputs: { ...r.inputs, planned_stops: r.inputs.planned_stops.length },
    });
    const differs = difference(shown(theirs), shown(ours));
    if (differs) found.push(`roi ${codes.join()}${differs}`);
  }
  // Two that start together come in either order from the API.
  const first = (a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at) || (a.id < b.id ? -1 : 1);
  const stops = (r) => ({ ...r, stops: r.stops.map((s) => ({ ...s, created_at: 0 })).sort(first) });
  asks.push('planned-stops');
  const differs = difference(stops(own(await ask('planned-stops'))), stops(await post('planned-stops')));
  if (differs) found.push(`planned-stops${differs}`);
  return { asked: asks.length, found };
}
