// The sample site's warning performance (#654, js/lib/sample-performance.ts) against the API's:
// test/fixtures/sample-performance.json holds a small site, questions on it and the reports, and the API must
// give the same (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-performance.test.js, then npm run format.
import { beforeEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createApiClient } from '../js/lib/api.ts';
import { performanceOf } from '../js/lib/sample-performance.ts';
import { clockOf, sampleSite } from '../js/lib/sample-site.ts';
import { END, fileOf } from '../scripts/sample-site.js';

const HOUR = 3_600_000;
const START = Date.parse('2026-03-01T00:00:00Z');
const iso = (hours) => new Date(START + Math.round(hours * 3600) * 1000).toISOString();

// Forty days: four machines, one watched by two detectors, one by none; a clock change; stops planned by
// their code, for a machine or for the whole site; causes recorded, before a stop too.
function made() {
  let seed = 654;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const some = (n, make) => Array.from({ length: n }, make);
  const pick = (of) => of[Math.floor(random() * of.length)];
  const detectors = [
    { name: 'a-pressure', signal_tag: 'm1.p', asset: 'M-1', from: iso(0), until: iso(900) },
    { name: 'b-current', signal_tag: 'm1.i', asset: 'M-1', from: iso(300), until: iso(960) },
    { name: 'c-heat', signal_tag: 'm2.t', asset: 'M-2', from: iso(20), until: iso(960) },
    { name: 'd-idle', signal_tag: 'm3.v', asset: 'M-3', from: iso(0), until: iso(100) }, // stopped early
  ].map((d) => ({ id: d.name, ...d }));
  const events = [
    ...some(90, () => [pick(['M-1', 'M-2', 'M-3', 'M-4']), 'downtime', pick(['E1', 'E2', 'PM', 'Ü 3'])]),
    ...some(30, () => [pick(['M-1', 'M-2']), 'scrap', pick(['E1', 'POR', 'PM'])]),
    ...some(6, () => ['M-2', 'other', 'note']),
  ].map(([asset, kind, code]) => ({ at: iso(random() * 970), asset, kind, code, signal_tag: `${asset}.${kind}` }));
  // A part scrapped as its machine stops: listed in the order of their signals' tags.
  for (const kind of ['scrap', 'downtime'])
    events.push({ at: iso(950), asset: 'M-1', kind, code: 'E1', signal_tag: `M-1.${kind}` });
  const warnings = detectors.flatMap((d, k) =>
    some(k === 3 ? 2 : 14, (_x, i) => {
      const at = k === 1 && i === 0 ? 500 : k === 0 && i === 0 ? 500 : random() * (k === 3 ? 100 : 950); // at one moment
      const outcome = pick(['true_alarm', 'true_alarm', 'false_alarm', 'unknown', null]);
      return { detector: d.name, started_at: iso(at), outcome, resolved_at: outcome && iso(at + random() * 60) };
    }),
  );
  const stops = some(24, (_x, i) => ({ asset: pick(['M-1', 'M-2', 'M-3', null]), at: i * 40 + random() * 9 })).map(
    ({ asset, at }) => ({ asset, starts_at: iso(at), ends_at: iso(at + 4) }),
  );
  // At the limits, on a machine of its own, where no stop above is: an event one horizon (8 h) after a warning,
  // one as its warning starts, one in the next month by the site's clock alone, a stop planned for the whole
  // site, a warning one horizon before the end, and an event and a warning as a planned stop starts and as it ends.
  detectors.push({ id: 'e-edges', name: 'e-edges', signal_tag: 'm5.x', asset: 'M-5', from: iso(0), until: iso(965) });
  for (const at of [108, 140, 742.5, 862, 880, 884])
    events.push({ at: iso(at), asset: 'M-5', kind: 'downtime', code: 'E1', signal_tag: 'M-5.downtime' });
  for (const at of [100, 140, 740, 861, 880, 884, 957]) {
    const outcome = at === 740 ? 'true_alarm' : null;
    warnings.push({ detector: 'e-edges', started_at: iso(at), outcome, resolved_at: outcome && iso(745) });
  }
  stops.push({ asset: null, starts_at: iso(860), ends_at: iso(864) });
  stops.push({ asset: 'M-5', starts_at: iso(880), ends_at: iso(884) });
  return { detectors, events, warnings, stops, planned: ['PM'] };
}
const QUESTIONS = [
  { start: 0, end: 965, horizon: 8, codes: [] },
  { start: 0, end: 965, horizon: 72, codes: ['E1', 'Ü 3'] },
  { start: 200, end: 400, horizon: 336, codes: [] },
  { start: 480, end: 965, horizon: 24, codes: ['POR'] },
  { start: 940, end: 965, horizon: 1, codes: [] },
  { start: 964, end: 965, horizon: 1, codes: ['none'] }, // nothing to go by
];

const file = new URL('./fixtures/sample-performance.json', import.meta.url);
const berlin = clockOf('Europe/Berlin');
const asked = (site, q) =>
  performanceOf({
    ...{ start: Date.parse(iso(q.start)), end: Date.parse(iso(q.end)), horizon: q.horizon * HOUR, codes: q.codes },
    detectors: site.detectors,
    warnings: [...site.warnings]
      .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
      .map((w) => ({ ...w, detector_id: w.detector })),
    events: site.events.map((e) => ({ ...e, at: Date.parse(e.at) })),
    ...{ stops: site.stops, planned: site.planned, clock: berlin },
  });

test('the sample’s warnings are scored as the API scores them', () => {
  const site = made();
  const answers = QUESTIONS.map((q) => ({ ...q, start: iso(q.start), end: iso(q.end), gives: asked(site, q) }));
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, `${JSON.stringify({ site, answers }, null, 2)}\n`);
  assert.deepEqual(JSON.parse(JSON.stringify({ site, answers })), JSON.parse(readFileSync(file, 'utf8')));
  const [whole] = answers;
  assert.ok(whole.gives.totals.caught > 5 && whole.gives.totals.false_warnings > 3);
  assert.equal(answers[1].gives.time_to_cause.length, 2);
  assert.ok(answers.some((a) => a.gives.events.some((e) => e.cause_seconds === 0)));
});

test('an event or a warning at a limit counts as the API counts it', () => {
  const r = asked(made(), QUESTIONS[0]);
  const edges = r.detectors.find((d) => d.name === 'e-edges');
  const { events, caught, warnings, true_warnings, false_warnings, pending_warnings } = edges;
  // The stop planned for the whole site takes an event and a warning with it; the machine's own those at its start,
  // not those as it ends.
  assert.deepEqual([events, caught], [4, 3]);
  // Exactly one horizon later is too late; one horizon before the end, nothing came: false, not still to tell.
  assert.deepEqual([warnings, true_warnings, false_warnings, pending_warnings], [5, 3, 2, 0]);
  const on = Object.fromEntries(r.events.filter((e) => e.asset === 'M-5').map((e) => [e.at, e.warning_seconds]));
  assert.deepEqual(on, { [iso(108)]: null, [iso(140)]: 0, [iso(742.5)]: 2.5 * 3600, [iso(884)]: 0 });
  // 22:30 on 31 March in UTC is 1 April on the site's clock.
  const [april] = asked(
    { ...made(), events: made().events.filter((e) => e.at === iso(742.5)) },
    QUESTIONS[0],
  ).time_to_cause;
  assert.deepEqual([april.month, april.stops], ['2026-04', 1]);
});

test('more events than the API scores at once are refused in its words', () => {
  const at = Date.parse(iso(1));
  const events = Array.from({ length: 20_001 }, () => ({
    at,
    asset: 'M-9',
    kind: 'scrap',
    code: 'E',
    signal_tag: 's',
  }));
  const ask = (n) =>
    performanceOf({
      ...{ start: at, end: at, horizon: HOUR, codes: [], detectors: [], warnings: [], stops: [], planned: [] },
      ...{ events: events.slice(n), clock: berlin },
    });
  assert.throws(() => ask(0), /More than 20000 events in this period: choose a shorter one, or some codes/);
  assert.deepEqual(ask(1).unwatched, [{ asset: 'M-9', events: 20_000 }]);
});

describe('on the recorded plant', () => {
  const part = (name) => {
    const window = {};
    new Function('window', readFileSync(fileOf(name), 'utf8'))(window);
    return Promise.resolve(window.tilesPages[`sample-${name}`].make());
  };
  const plant = { site: { id: '' } };
  const WATCHED = ['DT-HYD', 'DT-FUR', 'DT-DIE'];
  beforeEach(() => {
    const kept = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => kept.get(k) ?? null,
      setItem: (k, v) => void kept.set(k, String(v)),
      removeItem: (k) => void kept.delete(k),
    });
  });
  const open = async () => {
    const user = () => ({ name: 'Ana', email: 'ana@example.com' });
    const site = await sampleSite({ part, now: () => END + 2 * HOUR, user });
    plant.site = site.site;
    return createApiClient({ baseUrl: 'sample:', fetch: site.fetch });
  };
  const ask = async (days, hours, codes) =>
    (await open()).performance(plant.site.id, { days, horizonHours: hours, codes });
  const figures = ({ totals: t }) => [t.caught, t.events, t.warnings, t.true_warnings, t.false_warnings];

  // As the API answers over the same days (scripts/sample-site.js --check asks it).
  test('the failures its detectors watch: four of four in 30 days, seven of eleven in 90', async () => {
    assert.deepEqual(figures(await ask(30, 336, WATCHED)), [4, 4, 3, 3, 0]);
    assert.deepEqual(figures(await ask(90, 336, WATCHED)), [7, 11, 7, 7, 0]);
    assert.deepEqual(figures(await ask(30, 8, [])).slice(0, 2), [31, 2580]);
  });

  test('a warning resolved here as a true alarm is the cause of the stop it warned of', async () => {
    const before = await ask(30, 336, WATCHED);
    assert.deepEqual(before.time_to_cause, []);
    const [event] = before.events.filter((e) => e.detector);
    const api = await open();
    const all = await api.warnings.list(plant.site.id, { limit: 100 });
    const warning = all.find((w) => w.detector === event.detector && w.started_at === event.warned_at);
    await api.warnings.resolve(plant.site.id, warning.id, 'true_alarm');
    const after = await ask(30, 336, WATCHED);
    assert.equal(after.totals.confirmed.true_alarm, before.totals.confirmed.true_alarm + 1);
    assert.ok(after.time_to_cause[0].stops >= 1);
    assert.deepEqual(figures(after), figures(before));
  });

  test('the planned stops are the plant’s, the latest first, and nobody changes them here', async () => {
    const api = await open();
    const { stops, codes, more } = await api.plannedStops(plant.site.id);
    assert.deepEqual([stops.length, more], [483, false]);
    assert.ok(codes.includes('PL-PM') && stops[0].starts_at > stops[1].starts_at);
    await assert.rejects(api.setPlannedCodes(plant.site.id, []), { status: 501 });
  });
});
