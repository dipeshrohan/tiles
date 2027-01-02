// Records the sample site (#654): what the Tiles API answers for the die-casting sample plant's demo
// site (`docker compose --profile demo up`, api/src/tiles_api/sample_plant/demo.py), as the classic
// scripts js/page-sample-<part>.js (PARTS), which js/lib/sample-site.ts answers from in the browser.
//
//   TILES_API=http://localhost:8000 node scripts/sample-site.js          write them (then npm run build)
//   TILES_API=http://localhost:8000 node scripts/sample-site.js --check  fail when they aren't the API's
//
// Nothing is changed in what is recorded, but for what differs from one load of the demo to the next:
// - times: the demo moves the plant's year on by whole weeks; they are moved back to the plant's own,
//   and what happened as the demo was loaded is at the readings' end, but for a detector raising a
//   warning, which is at the reading that made it (its start), as with a detector that was running;
// - ids: random in a database, here made from what they name, so a warning keeps its id;
// - numbers: to 9 significant digits, as machines differ in the last ones of a model's output. The last
//   week's readings are kept to the last digit, as a wear check may turn on it: --check allows a model's
//   there what machines differ by.
//
// The batch tables' rows aren't the API's to list: they are read from its database, by psql in the Compose
// stack (TILES_PSQL names another way to run it, such as `docker exec my-db psql`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GROUPS, groupOf, hoursOf, packEvents, packHours, packWeek, weekOf } from '../js/lib/sample-pack.ts';
import { packTable, TABLES } from '../js/lib/sample-tables.ts';
import { packJobs } from '../js/lib/sample-maintenance.ts';
import { hourly } from '../js/lib/sample-series.ts';

const ROOT = join(import.meta.dirname, '..');
const API = process.env.TILES_API ?? 'http://localhost:8000';
const SITE = 'aldermoor-kesselbach';
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
export const START = '2026-03'; // the demo's first month
export const END = Date.parse('2026-06-01T00:00:00+02:00'); // the demo's three months, in the plant's time
export const PARTS = [
  'plant',
  'warnings',
  'events',
  'floor',
  'maintenance',
  ...GROUPS.flatMap((g) => [`week-${g}`, `hours-${g}`]),
  ...TABLES.map((t) => `table-${t}`),
];
const SHOTS = 20; // how many of the latest shots' curves are kept, each a reading every 5 ms

export const fileOf = (part) => join(ROOT, `js/page-sample-${part}.js`);
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)/g;

async function get(path, body) {
  const token = process.env.TILES_TOKEN;
  const headers = token ? { Authorization: `Bearer ${token}` } : { 'X-Tiles-User': 'demo@example.com' };
  const res = await fetch(API + path, {
    headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body }),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

// A batch table's rows, in the order they were added.
function rowsOf(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`not a batch table's id: ${id}`);
  const [run, ...args] = (process.env.TILES_PSQL ?? 'docker compose exec -T db psql').split(' ');
  const sql = `SELECT row FROM dataset_rows WHERE dataset_id = '${id}' ORDER BY i`;
  const out = execFileSync(run, [...args, '-U', 'tiles', '-d', 'tiles', '-tAc', sql], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 2 ** 20,
  });
  return out
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

async function pages(path, size, take = (x) => x) {
  const all = [];
  for (;;) {
    const page = take(await get(`${path}${path.includes('?') ? '&' : '?'}limit=${size}&offset=${all.length}`));
    all.push(...page);
    if (page.length < size) return all;
  }
}

// `fn` over the items, eight at a time, the results in their order.
async function each(items, fn) {
  const out = [];
  const queue = items.map((item, i) => [item, i]);
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) out[next[1]] = await fn(next[0]);
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

// A signal's readings from `from` to `to`, every one: asked for in parts the API gives as they are.
async function raw(site, signal, from, to) {
  const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
  const s = await get(`/sites/${site}/signals/${signal}/series?from=${iso(from)}&to=${iso(to)}&points=5000`);
  if (s.bucket_s === null) return s.points;
  const middle = Math.floor((from + to) / 2);
  return [...(await raw(site, signal, from, middle)), ...(await raw(site, signal, middle, to))];
}

const readingsOf = (points) => points.map((p) => ({ at: Date.parse(p.at), v: p.value, text: p.text ?? undefined }));

// Each hour of a signal's readings, as the API averages them: from its buckets of an hour, or from the
// readings themselves when it gives those, there being so few.
async function hoursFrom(site, signal, from, to) {
  const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());
  const points = (to - from) / HOUR;
  const s = await get(`/sites/${site}/signals/${signal}/series?from=${iso(from)}&to=${iso(to)}&points=${points}`);
  if (s.bucket_s === null) {
    const rows = readingsOf(s.points);
    const hours = hourly(rows);
    // Never more than one an hour: with the time of each.
    return hours.length === rows.length ? hours.map((h, i) => ({ ...h, read: rows[i].at })) : hours;
  }
  if (s.bucket_s !== 3600) throw new Error(`buckets of ${s.bucket_s} s, not of an hour`);
  return s.points.map((p) => ({ at: Date.parse(p.at), n: p.n, mean: p.value, min: p.min, max: p.max }));
}

// When the latest SHOTS shots begin, given their curves' readings: a pause of seconds parts two shots.
function shotsFrom(rows) {
  const starts = rows.filter((r, i) => i === 0 || r.at - rows[i - 1].at > 5000).map((r) => r.at);
  if (starts.length < SHOTS + 1) throw new Error(`only ${starts.length} shots`);
  return starts.at(-SHOTS);
}

// The readings: the last week's whole, three months by the hour, and the event streams.
async function readings(site, signals, names, ms) {
  const [end, own] = [END + ms, (rows) => rows.map((r) => ({ ...r, at: r.at - ms }))];
  // An hour more than a week: a week that a clock change makes longer is whole too.
  const [start, week] = [Date.parse(`${START}-01T00:00:00+01:00`) + ms, end - WEEK - HOUR];
  const parts = {};
  const events = signals.filter((s) => typeof s.last_value === 'string');
  parts.events = Object.fromEntries(
    await each(events, async (s) => {
      const all = own(readingsOf(await raw(site, s.id, start - 53 * WEEK, end)));
      return [names.get(s.id), packEvents(all)];
    }),
  );
  const measured = signals.filter((s) => !events.includes(s) && s.last_at).sort((a, b) => (a.tag < b.tag ? -1 : 1));
  for (const group of GROUPS) {
    const of = measured.filter((s) => groupOf(s.tag) === group);
    const read = await each(of, async (s) => {
      let from = week;
      let rows = readingsOf(await raw(site, s.id, week, end));
      if (s.tag.includes('.shot.')) {
        from = shotsFrom(rows);
        rows = rows.filter((r) => r.at >= from);
      }
      const hours = (await hoursFrom(site, s.id, start, end)).map((h) => ({
        ...h,
        at: h.at - ms,
        ...(h.read === undefined ? {} : { read: h.read - ms }),
      }));
      return { id: names.get(s.id), from: from - ms, rows: own(rows), hours };
    });
    parts[`week-${group}`] = packWeek(week - ms, read);
    parts[`hours-${group}`] = packHours(start - ms, read);
  }
  return parts;
}

// The stretches of time to record around warnings: at least what the page's chart shows of each
// (chartRange in js/lib/warnings.ts; test/sample-site.test.js checks), joined where they overlap. With some
// hours more: moved on across a clock change, a warning can be an hour longer or shorter.
function stretches(warnings) {
  const out = [];
  const around = warnings.map((w) => {
    const [start, end] = [Date.parse(w.started_at), Date.parse(w.ended_at ?? w.last_at)];
    const pad = Math.max(2 * (end - start), HOUR);
    return { from: start - pad - 4 * HOUR, to: end + pad / 2 + 4 * HOUR };
  });
  for (const s of around.sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

export async function record() {
  const site = (await get('/sites')).find((s) => s.slug === SITE);
  if (!site) throw new Error(`no site ${SITE}: load the demo first`);
  const root = `/sites/${site.id}`;
  const signals = await pages(`${root}/signals`, 500, (r) => r.signals);
  const latest = Math.max(...signals.map((s) => Date.parse(s.last_at ?? 0)));
  const ms = Math.ceil((latest - END) / WEEK) * WEEK; // the weeks the demo was moved on by

  const [me, members, graph, list] = await Promise.all([
    get(`${root}/me`),
    get(`${root}/members`),
    get(`${root}/ontology/graph?view=head`),
    pages(`${root}/warnings`, 200),
  ]);
  const warnings = await each(list, (w) => get(`${root}/warnings/${w.id}`));
  for (const w of warnings) {
    for (const a of w.activity) if (a.action === 'raised') a.at = w.started_at;
    // In the plant's part already: js/lib/sample-site.ts gives them back.
    delete w.signal_source;
    delete w.signal_description;
  }
  const similar = await each(list, (w) => get(`${root}/warnings/${w.id}/similar`));

  // The ids: each from what it names.
  const names = new Map();
  const name = (id, of) => names.set(id, createHash('sha256').update(of).digest('hex').slice(0, 12));
  const own = (at) => new Date(Date.parse(at) - ms).toISOString();
  name(site.id, `site ${site.slug}`);
  for (const m of members) name(m.user_id, `user ${m.email}`);
  for (const s of signals) name(s.id, `signal ${s.tag}`);
  for (const w of warnings) {
    name(w.id, `warning ${w.detector} ${own(w.started_at)}`);
    name(w.detector_id, `detector ${w.detector}`);
  }
  for (const s of similar) for (const d of s.datasets) name(d.id, `dataset ${d.name}`);

  // What the Plant page asks for each machine; the names below give its ids.
  const [coverage, life, planned, detectors, models] = await Promise.all(
    ['coverage', 'remaining-life', 'planned-stops', 'detectors', 'models'].map((p) => get(`${root}/${p}`)),
  );
  // What each detector has judged: of a period longer than the plant's readings.
  const { detectors: judged } = await get(`${root}/performance?days=366&codes=DT-HYD`);
  if (judged.some((d) => !d.asset)) throw new Error('a detector without an asset');
  if (planned.more) throw new Error('more planned stops than the API lists');
  for (const d of detectors) name(d.id, `detector ${d.name}`);
  for (const s of planned.stops) name(s.id, `stop ${s.asset} ${own(s.starts_at)} ${s.reason}`);

  // The batch tables of the last month, one of each casting machine: their rows aren't the API's to list, so
  // they come from its database. Their times are the plant's own: the demo doesn't move them on.
  const datasets = await get(`${root}/datasets`);
  const last = new Date(END - 1).toISOString().slice(0, 7);
  const rows = {};
  const kept = await Promise.all(
    TABLES.map(async (file) => {
      const of = datasets.find((d) => d.name.toLowerCase().endsWith(`${file.slice(0, 2)}-${file.slice(2)} ${last}`));
      if (!of) throw new Error(`no batch table of ${file} in ${last}`);
      const d = { ...(await get(`${root}/datasets/${of.id}`)), preview: undefined };
      name(d.id, `dataset ${d.name}`);
      rows[`table-${file}`] = packTable(d.columns, rowsOf(d.id));
      return { ...d, file };
    }),
  );

  const jobs = await pages(`${root}/maintenance-jobs`, 200, (r) => r.jobs);
  const choices = await get(`${root}/maintenance-jobs/choices`);

  const plain = (v) => {
    if (typeof v === 'number') return Number(v.toPrecision(9));
    if (typeof v === 'string')
      return (
        names.get(v) ??
        // A time inside a sentence too, as the API writes it there.
        v.replace(TIME, (time) => {
          const at = new Date(Math.min(Date.parse(time) - ms, END)).toISOString();
          return time === v ? at : `${at.slice(0, 19)}+00:00`;
        })
      );
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [names.get(k) ?? k, plain(x)]));
    return v;
  };

  const bySignal = new Map();
  for (const w of warnings) bySignal.set(w.signal_id, [...(bySignal.get(w.signal_id) ?? []), w]);
  const around = {};
  for (const [signal, of] of [...bySignal].sort(([a], [b]) => (names.get(a) < names.get(b) ? -1 : 1)))
    around[names.get(signal)] = await each(stretches(of), async ({ from, to }) => {
      let at = from;
      const t = [];
      const v = [];
      for (const p of await raw(site.id, signal, from, to)) {
        t.push(Date.parse(p.at) - at);
        at = Date.parse(p.at);
        v.push(plain(p.value));
      }
      return { from: from - ms, to: to - ms, t, v };
    });

  const by = (key) => (a, b) => (key(a) < key(b) ? -1 : 1);
  const recorded = plain(warnings).sort(by((w) => `${w.started_at} ${w.id}`));
  const alike = new Map(warnings.map((w, i) => [names.get(w.id), plain(similar[i])]));
  return {
    live: { root, ms, names }, // not a part: where it was recorded, and by how much it was moved on
    plant: {
      start: START,
      end: new Date(END).toISOString(),
      site: plain(site),
      me: plain(me),
      members: plain(members).sort(by((m) => m.email)),
      graph: plain(graph),
      signals: plain(signals).sort(by((s) => s.tag)),
      tables: plain(kept),
      tablesInAll: datasets.length,
    },
    warnings: {
      warnings: recorded,
      similar: Object.fromEntries(recorded.map((w) => [w.id, alike.get(w.id)])),
      readings: around,
    },
    floor: {
      machines: coverage.machines,
      components: plain(life.components).map((c) => ({
        ...c,
        window: undefined, // depends on now: worked out when shown
        window_needed: undefined,
        window_safe: undefined,
      })),
      stops: planned.stops
        .map(({ id, asset, starts_at, ends_at, reason }) => ({
          ...{ id: names.get(id), asset, starts_at: own(starts_at), ends_at: own(ends_at), reason },
        }))
        .sort(by((s) => `${s.starts_at} ${s.ends_at} ${s.id}`)),
      codes: planned.codes,
      detectors: detectors
        .map(({ id, name, signal_tag, on_asset, enabled }) => ({
          id: names.get(id),
          name,
          signal_tag,
          on_asset,
          enabled,
        }))
        .sort(by((d) => d.name)),
      judged: judged.map((d) => ({
        ...{ id: names.get(d.id), name: d.name, signal_tag: d.signal_tag, asset: d.asset },
        ...{ from: own(d.judged_from), until: own(d.judged_until) },
      })),
      models: models.filter((m) => m.kind === 'design'),
    },
    maintenance: packJobs(plain(jobs), choices),
    ...rows,
    ...(await readings(site.id, signals, names, ms)),
  };
}

// A part as a classic script beside the bundle (file:// too), of the shape fileOnDemand reads
// (js/lib/pages.ts); scripts/pages.js puts its build in the bundle.
export function script(part, data) {
  const json = JSON.stringify(data);
  const build = createHash('sha256').update(json).digest('hex').slice(0, 12);
  return `// Recorded from the Tiles API by scripts/sample-site.js: the sample plant, made up. Do not edit.
(window.tilesPages ||= {})['sample-${part}'] = { build: '${build}', make: () => (${json}) };
`;
}

// Whether two recordings of a part are one: the same text, but for a model's outputs, worked out to their
// last digit by the machine that loaded the plant. Those may differ by one in their ninth.
export function alike(part, a, b) {
  if (JSON.stringify(a) === JSON.stringify(b)) return true;
  const [of, output] = part.startsWith('week-')
    ? [(data, id) => weekOf(data, id).rows.map((r) => [r.at, r.v]), (s) => 'x' in s]
    : [(data, id) => hoursOf(data, id).map((h) => [h.at, h.read ?? h.at, h.n, h.mean, h.min, h.max]), (s) => s.d > 5];
  if (!/^(week|hours)-/.test(part) || a.from !== b.from) return false;
  const ids = Object.keys(a.signals);
  if (ids.join() !== Object.keys(b.signals).join()) return false;
  return ids.every((id) => {
    const [x, y] = [of(a, id), of(b, id)];
    if (a.signals[id].from !== b.signals[id].from || x.length !== y.length) return false;
    if (!output(a.signals[id]) || !output(b.signals[id])) return JSON.stringify(x) === JSON.stringify(y);
    const largest = x.reduce(
      (m, row) =>
        Math.max(
          m,
          ...row
            .slice(-3)
            .filter((v) => v < 1e9)
            .map(Math.abs),
        ),
      0,
    );
    const off = 2e-8 * largest;
    return x.every((row, i) => row.every((v, k) => v === y[i][k] || (v < 1e9 && Math.abs(v - y[i][k]) <= off)));
  });
}
const readPart = (part) => {
  const window = {};
  new Function('window', readFileSync(fileOf(part), 'utf8'))(window);
  return window.tilesPages[`sample-${part}`].make();
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const data = await record();
  const check = process.argv.includes('--check');
  let stale = false;
  for (const part of PARTS) {
    const code = script(part, data[part]);
    if (!check) writeFileSync(fileOf(part), code);
    else if (readFileSync(fileOf(part), 'utf8') !== code && !alike(part, readPart(part), data[part])) {
      stale = true;
      console.error(`${fileOf(part)} isn't what the API answers now: record it again (docs/sample-site.md)`);
    }
  }
  if (stale) process.exit(1);
  if (check) {
    const { wrong } = await import('./sample-answers.js');
    const { asked, found } = await wrong((path, body) => get(`${data.live.root}/${path}`, body), data.live, END, data);
    for (const differs of found) console.error(`the sample site answers otherwise than the API: ${differs}`);
    if (found.length) process.exit(1);
    console.log(`${asked} answers worked out as the API does`);
  }
  console.log(`sample site ${check ? 'checked' : 'recorded'}: ${data.warnings.warnings.length} warnings`);
}
