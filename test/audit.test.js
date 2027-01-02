// The audit log in words (T1.18): each entry's fields before and after, secrets never with their value.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { auditDetail, auditText, describeAudit } from '../js/lib/audit.ts';
import { auditRow } from '../js/lib/settings-page.ts';
import { setLocale, addCatalogue } from '../js/lib/i18n.ts';

const e = (action, before, after) => ({
  id: 7,
  at: '2026-12-01T08:00:00Z',
  actor_id: 'u1',
  actor_name: 'Ana',
  action,
  entity_type: 'x',
  entity_id: 'y1',
  before,
  after,
  request_id: null,
});

test('an entry lists the fields that changed, before and after, and what stayed the same', () => {
  const entry = e(
    'signal.update',
    { tag: 'oven.temp', unit: '°C', range_max: null, sensor: false },
    { tag: 'oven.temp', unit: 'K', range_max: 0.125, sensor: true },
  );
  assert.deepEqual(auditDetail(entry), {
    changes: [
      { field: 'unit', before: '°C', after: 'K' },
      { field: 'expected maximum', before: 'None', after: '0.125' },
      { field: 'sensor marking', before: 'No', after: 'Yes' },
    ],
    same: [{ field: 'tag', after: 'oven.temp' }],
  });
  assert.equal(auditText(entry), 'unit: °C → K; expected maximum: None → 0.125; sensor marking: No → Yes');
});

test('nested settings are named by their path, lists and times are readable', () => {
  const { changes } = auditDetail(
    e(
      'app.update',
      { name: 'Wear', config: { k: 6, codes: ['A'], from: '2026-12-01T08:00:00Z' } },
      { name: 'Wear', config: { k: 8, codes: ['A', 'B'], from: '2026-12-02T08:00:00Z' } },
    ),
  );
  assert.deepEqual(changes.slice(0, 2), [
    { field: 'settings › k value', before: '6', after: '8' },
    { field: 'settings › codes', before: 'A', after: 'A, B' },
  ]);
  assert.match(changes[2].before, /^1 Dec 2026, 08:00:00/);
});

test('something made or removed, or an old entry without one side, shows only the side recorded', () => {
  assert.deepEqual(auditDetail(e('planned_stop.create', null, { asset: 'DC-01', reason: '' })).changes, [
    { field: 'asset', after: 'DC-01' },
  ]);
  assert.deepEqual(auditDetail(e('document.archive', { title: 'SOP 14' }, null)).changes, [
    { field: 'title', before: 'SOP 14' },
  ]);
  assert.deepEqual(auditDetail(e('work_order.approve', { status: 'draft' }, { note: 'ok' })).changes, [
    { field: 'status', before: 'Draft' },
    { field: 'note', after: 'ok' },
  ]);
  assert.deepEqual(auditDetail(e('copilot.conversation.create', null, null)), { changes: [], same: [] });
});

const NODE = { id: 'm1', type: 'Machine', label: 'Press 1', props: { asset: 'P-1' } };

test('a commit lists each ontology change with the value it replaced', () => {
  const commit = {
    message: 'Tidy up',
    ops: [
      { kind: 'setProp', id: 'm2', key: 'speed', value: 12 },
      { kind: 'removeEdge', id: 'e1' },
      { kind: 'removeNode', id: 'm1' },
      { kind: 'addNode', node: { id: 'l1', type: 'Line', label: 'Line 9', props: {} } },
    ],
    inverses: [
      { kind: 'removeNode', id: 'l1' },
      { kind: 'addNode', node: NODE },
      { kind: 'addEdge', edge: { id: 'e1', from: 'l2', rel: 'contains', to: 'm1' } },
      { kind: 'setProp', id: 'm2', key: 'speed', value: 10 },
    ],
  };
  const want = [
    { field: 'm2 › speed', before: '10', after: '12' },
    { field: 'l2 —contains→ Press 1', after: 'Removed' },
    { field: 'Machine Press 1', before: 'asset: P-1', after: 'Removed' },
    { field: 'Line Line 9', after: 'Added' },
  ];
  assert.deepEqual(auditDetail(e('ontology.commit', null, commit)).changes, [
    { field: 'message', after: 'Tidy up' },
    ...want,
  ]);
  // Approving a request keeps the commit it made whole: read the same.
  assert.deepEqual(
    auditDetail(e('ontology.review.approve', { status: 'open' }, { status: 'approved', commit })).changes,
    [
      { field: 'status', before: 'Waiting for review', after: 'Approved' },
      { field: 'message', after: 'Tidy up' },
      ...want,
    ],
  );
  // Staged ops keep no inverses: the value before isn't made up.
  assert.deepEqual(auditDetail(e('ontology.stage', null, { ops: [commit.ops[0]] })).changes, [
    { field: 'm2 › speed', before: undefined, after: '12' },
  ]);
  assert.deepEqual(auditDetail(e('ontology.discard', { ops: [commit.ops[3]] }, null)).changes, [
    { field: 'Line Line 9', after: 'Discarded: Added' },
  ]);
});

test('staged changes thrown away say so, and what an op names by id is named', () => {
  const ops = [
    { kind: 'setProp', id: 'm2', key: 'speed', value: 12 },
    { kind: 'removeNode', id: 'm3' },
    { kind: 'removeEdge', id: 'e1' },
    { kind: 'addEdge', edge: { id: 'e2', from: 'l2', rel: 'contains', to: 'm2' } },
    { kind: 'removeEdge', id: 'e2' },
    { kind: 'removeNode', id: 'gone' }, // nothing knows its label: its id
  ];
  const names = { m2: 'Press 2', m3: 'Press 3', l2: 'Line 2', e1: 'Line 1 —contains→ Press 1' };
  const fields = ['Press 2 › speed', 'Press 3', names.e1, 'Line 2 —contains→ Press 2', 'Line 2 —contains→ Press 2'];
  const values = ['12', 'Removed', 'Removed', 'Added', 'Removed', 'Removed'];
  const said = (action, before, after) =>
    auditDetail(e(action, before, after)).changes.map((c) => [c.field, c.before, c.after]);
  const want = (say) => [...fields, 'gone'].map((f, i) => [f, undefined, say(values[i])]);
  assert.deepEqual(said('ontology.stage', null, { ops, names }), want(String));
  for (const action of ['ontology.discard', 'ontology.unstage'])
    assert.deepEqual(
      said(action, { ops, names }, null),
      want((v) => `Discarded: ${v}`),
    );
  // A commit has the relationship in its inverses, by ids: the label recorded stands.
  const commit = { ops: [ops[2]], inverses: [{ kind: 'addEdge', edge: { ...ops[3].edge, id: 'e1' } }], names };
  assert.deepEqual(said('ontology.commit', null, commit), [[names.e1, undefined, 'Removed']]);
  // Taken back to rework, a request's changes are staged again, not thrown away.
  const rework = said('ontology.review.rework', { status: 'open' }, { status: 'withdrawn', ops, names });
  assert.deepEqual(rework, [['status', 'Waiting for review', 'Withdrawn'], ...want(String)]);
});

test('the numbers of a work order export are its orders, not a number format', () => {
  const said = (action, after) => auditDetail(e(action, null, after)).changes.map((c) => [c.field, c.after]);
  const exported = { file: 'orders.csv', numbers: [8, 9] };
  for (const action of ['work_order.export', 'work_order.export_again'])
    assert.deepEqual(said(action, exported)[1], ['work orders', '8, 9']);
  assert.deepEqual(said('preferences.update', { numbers: 'en-GB' }), [['number format', 'en-GB']]);
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  try {
    setLocale('de');
    assert.deepEqual(said('work_order.export', exported)[1], ['Arbeitsaufträge', '8, 9']);
    assert.deepEqual(said('preferences.update', { numbers: 'en-GB' }), [['Zahlenformat', 'en-GB']]);
  } finally {
    setLocale('en');
  }
});

test('an import of past maintenance jobs says how many were new, changed and unchanged', () => {
  assert.equal(
    describeAudit(e('import.start_maintenance', null, { name: 'cmms.csv' })),
    'Started importing the maintenance jobs in cmms.csv',
  );
  const entry = e('import.finish_maintenance', null, { name: 'cmms.csv', jobs: 9, new: 2, changed: 3, unchanged: 4 });
  assert.equal(
    describeAudit(entry),
    'Finished importing the maintenance jobs in cmms.csv: 2 new, 3 changed, 4 unchanged',
  );
});

test('an import that filled in units lists them by tag', () => {
  const units = { 'oven.temp': '°C', unit: 'mm' }; // a tag is a name, not one of Tiles' own fields
  const entry = e('import.units', null, { name: 'line-2.csv', units });
  assert.equal(describeAudit(entry), 'Took the units of 2 signals from the imported file line-2.csv');
  assert.equal(
    describeAudit(e('import.units', null, { units: { a: 'K' } })),
    'Took the units of 1 signal from an imported file',
  );
  const listed = auditDetail(entry).changes.map((c) => [c.field, c.after]);
  assert.deepEqual(listed.slice(1), [
    ['units › oven.temp', '°C'],
    ['units › unit', 'mm'],
  ]);
});

test('an edge agent that filled in units reads as a sentence, and lists them by tag', () => {
  const entry = e('agent.units', null, { name: 'edge-01', units: { 'oven.temp': '°C', 'oven.speed': 'm/min' } });
  const one = e('agent.units', null, { name: 'edge-01', units: { 'oven.temp': '°C' } });
  assert.equal(describeAudit(entry), 'Took the units of 2 signals from edge agent edge-01');
  assert.equal(describeAudit(one), 'Took the units of 1 signal from edge agent edge-01');
  assert.equal(auditText(entry), 'name: edge-01; units › oven.temp: °C; units › oven.speed: m/min');
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  try {
    setLocale('de');
    assert.equal(describeAudit(entry), 'Einheiten von 2 Signalen vom Edge-Agent edge-01 übernommen');
    assert.equal(describeAudit(one), 'Einheiten von 1 Signal vom Edge-Agent edge-01 übernommen');
  } finally {
    setLocale('en');
  }
});

test('a tag or parameter named like a flag of a replaced secret keeps its value', () => {
  const units = { oil_replaced: 'l', 'press1.filter_replaced': 'h' };
  for (const action of ['agent.units', 'import.units'])
    assert.equal(auditText(e(action, null, { units })), 'units › oil_replaced: l; units › press1.filter_replaced: h');
  const params = (n) => ({ params: { oil_replaced: n } });
  assert.deepEqual(auditDetail(e('model.bind', params(1), params(2))).changes, [
    { field: 'parameters › oil_replaced', before: '1', after: '2' },
  ]);
  // Tiles' own flag beside them still reads as a secret that was replaced.
  assert.deepEqual(auditDetail(e('model.change', null, { token_replaced: true, units })).changes, [
    { field: 'token', before: 'Set, value not shown', after: 'Changed, value not shown' },
    { field: 'units › oil_replaced', after: 'l' },
    { field: 'units › press1.filter_replaced', after: 'h' },
  ]);
});

test('codes read as the words their page uses', () => {
  const said = (action, before, after) =>
    Object.fromEntries(auditDetail(e(action, before, after)).changes.map((c) => [c.field, c.after]));
  const config = { window: 200, direction: 'both', flat_spread: 1, cooldown: 0, k: 4, persist: 3 };
  assert.deepEqual(said('detector.create', null, { config }), {
    'settings › baseline readings': '200',
    'settings › direction': 'Either way',
    'settings › spread of a flat baseline': '1',
    'settings › readings before the next warning': '0',
    'settings › k value': '4',
    'settings › readings in a row': '3',
  });
  assert.equal(said('warning.resolve', { outcome: null }, { outcome: 'false_alarm' }).outcome, 'False alarm');
  assert.equal(said('insight.review', null, { decision: 'accepted' }).decision, 'Accepted');
  assert.equal(said('ontology.review.request', null, { source: 'person' }).source, 'A person');
  assert.equal(said('ontology.review.request', null, { source: 'copilot' }).source, 'Copilot');
  assert.equal(said('sweep.cancel', { status: 'queued' }, { status: 'cancelled' }).status, 'Cancelled');
  assert.equal(said('recommendation.approve', { status: 'proposed' }, { status: 'approved' }).status, 'Approved');
  assert.deepEqual(
    said(
      'preferences.update',
      { theme: 'system', language: 'auto', start: null, numbers: 'auto' },
      { theme: 'dark', language: 'de', start: 'work-orders', numbers: 'en-GB' },
    ),
    { theme: 'Dark', language: 'Deutsch', 'start page': 'Work orders', 'number format': 'en-GB' },
  );
  assert.deepEqual(said('detector_template.create', null, { grid: { direction: ['above', 'below'] } }), {
    'settings to try › direction': 'Above its baseline, Below its baseline',
  });
  // What people typed is no code: a description, or a model's own input.
  assert.equal(said('insight.update', { title: 'a' }, { title: 'open' }).title, 'open');
  assert.deepEqual(said('model.bind', null, { params: { window: 3 } }), { 'parameters › window': '3' });
});

// Each status the API's sources can write in an entry has its word (CODES in audit.ts).
test('every status and outcome of the API has a word', () => {
  const api = (f) => readFileSync(new URL(`../api/src/tiles_api/${f}.py`, import.meta.url), 'utf8');
  const literal = (f, re) => [...(api(f).match(re)?.[1] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]);
  const kinds = [
    ['ontology.review.approve', 'status', literal('api_reviews', /^Status = Literal\[(.*)\]/m)],
    ['insight.review', 'status', literal('api_insights', /^Status = Literal\[(.*)\]/m)],
    ['recommendation.approve', 'status', literal('api_recommendations', /^Status = Literal\[(.*)\]/m)],
    ['work_order.approve', 'status', literal('api_work_orders', /^Status = Literal\[(.*)\]/m)],
    ['work_order.draft', 'source', literal('api_work_orders', /source: Literal\[(.*)\]/)],
    ['work_order.draft', 'priority', literal('api_work_orders', /priority: Literal\[(.*)\] =/)],
    ['work_order.outcome', 'outcome', literal('api_work_orders', /outcome: Literal\[(.*?)\]/)],
    ['warning.resolve', 'outcome', literal('api_warnings', /^Outcome = Literal\[(.*)\]/m)],
    ['member.role', 'role', literal('api_members', /^RoleName = Literal\[(.*)\]/m)],
    ['feedback.send', 'mood', literal('api_feedback', /^Mood = Literal\[(.*)\]/m)],
    ['view.create', 'page', literal('api_views', /^Page = Literal\[(.*)\]/m)],
    ['detector.create', 'direction', literal('api_detectors', /direction: Literal\[(.*?)\]/)],
    ['signal.update', 'event_kind', literal('api_signals', /event_kind: Literal\[(.*?)\]/)],
    ['preferences.update', 'theme', literal('api_preferences', /theme: Literal\[(.*?)\]/)],
    ['preferences.update', 'motion', literal('api_preferences', /motion: Literal\[(.*?)\]/)],
    ['preferences.update', 'density', literal('api_preferences', /density: Literal\[(.*?)\]/)],
    ['preferences.update', 'time_zone', literal('api_preferences', /time_zone: Literal\[(.*?)\]/)],
  ];
  const messages = JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8'));
  addCatalogue('de', messages);
  try {
    setLocale('de');
    const known = new Set(Object.values(messages));
    for (const [action, field, codes] of kinds) {
      assert.ok(codes.length > 1, `${action} ${field}: no codes found`);
      for (const code of codes) {
        const [c] = auditDetail(e(action, null, { [field]: code })).changes;
        assert.ok(c.after !== code && known.has(c.after), `${action} ${field}: ${code} reads ${c.after}`);
      }
    }
  } finally {
    setLocale('en');
  }
});

test('a page kept as the start page reads by its title', () => {
  const views = readdirSync(new URL('../js/views/', import.meta.url)).map((f) => f.replace('.ts', ''));
  const start = (id) => auditDetail(e('preferences.update', null, { start: id })).changes[0].after;
  const raw = views.filter((id) => {
    const src = readFileSync(new URL(`../js/views/${id}.ts`, import.meta.url), 'utf8');
    const page = src.match(/^ {2}id: '([\w-]+)'/m)?.[1];
    return page && start(page) === page;
  });
  assert.deepEqual(raw, []);
});

test('a secret shows as set or changed, never with its value, whatever was stored', () => {
  const keys = [
    'token',
    'client_secret',
    'password',
    'webhook_url',
    'teams_webhook',
    'api_key',
    'apiKey',
    'clientSecret',
    'credentials',
    'private_key',
    // Named with more after the secret's word, or as people name a property.
    'token_hash',
    'tokens',
    'apiTokenV2',
    'password_old',
    'webhook_url_sealed',
    'api_key_id',
    'API key',
    'Passwort',
    'Kennwort HMI',
    'authorization_header',
    'secrets',
  ];
  for (const key of keys) {
    const out = [
      e('x.y', { [key]: 'hunter-old' }, { [key]: 'hunter-new' }),
      e('x.y', null, { [key]: 'hunter-new' }),
      e('x.y', { [key]: 'hunter-old' }, null),
      e('x.y', { [key]: 'hunter-same' }, { [key]: 'hunter-same' }),
      e('x.y', null, { config: { [key]: 'hunter-new' } }),
      e('x.y', null, { [key]: { value: 'hunter-new' } }),
      e('x.y', null, { hosts: [{ name: 'a', [key]: 'hunter-new', deep: { [key]: ['hunter-new'] } }] }),
      e('ontology.commit', null, {
        ops: [
          { kind: 'setProp', id: 'plc', key, value: 'hunter-new' },
          { kind: 'addNode', node: { ...NODE, props: { [key]: 'hunter-new' } } },
        ],
        inverses: [
          { kind: 'removeNode', id: 'm1' },
          { kind: 'setProp', id: 'plc', key, value: 'hunter-old' },
        ],
      }),
    ];
    for (const entry of out) {
      assert.ok(!JSON.stringify(auditDetail(entry)).includes('hunter'), key);
      assert.ok(!auditRow(entry).includes('hunter'), key);
      assert.ok(!auditText(entry).includes('hunter'), key);
    }
    const [{ before, after }] = auditDetail(out[0]).changes;
    assert.deepEqual([before, after], ['Set, value not shown', 'Changed, value not shown']);
  }
  // A property set to another secret changed; one set as it was didn't.
  const set = (was, value) =>
    auditDetail(
      e('ontology.commit', null, {
        ops: [{ kind: 'setProp', id: 'plc', key: 'key', value }],
        inverses: [{ kind: 'setProp', id: 'plc', key: 'key', value: was }],
      }),
    ).changes.map((c) => [c.before, c.after]);
  assert.deepEqual(set('hunter-old', 'hunter-new'), [['Set, value not shown', 'Changed, value not shown']]);
  assert.deepEqual(set('hunter', 'hunter'), [['Set, value not shown', 'Set, value not shown']]);
  assert.deepEqual(set(null, ''), [['Not set', 'Not set']]);
  assert.deepEqual(set(null, 'hunter'), [['Not set', 'Set, value not shown']]);
  const [first] = auditDetail(e('x.y', { token: false }, { token: true })).changes;
  assert.deepEqual([first.before, first.after], ['Not set', 'Set, value not shown']);
});

test('a secret inside a value, a name or a label is hidden on the page, in the sentence and in the CSV', () => {
  const url = (secret) => `https://ana:${secret}@example.com/x?token=${secret}`;
  const hook = 'https://acme.webhook.office.com/webhookb2/hunter/IncomingWebhook/hunter';
  const commit = {
    message: `Set ${url('hunter')}`,
    names: { plc: url('hunter') },
    ops: [
      { kind: 'setProp', id: 'plc', key: 'url', value: url('hunter-new') },
      { kind: 'addNode', node: { ...NODE, label: hook, props: { url: hook } } },
    ],
    inverses: [
      { kind: 'removeNode', id: 'm1' },
      { kind: 'setProp', id: 'plc', key: 'url', value: url('hunter') },
    ],
  };
  const entries = [
    e('ontology.commit', null, commit),
    e('ontology.discard', { ops: commit.ops }, null),
    e('app.update', { name: hook, config: { url: url('hunter') } }, { name: hook, config: { hosts: [{ url: hook }] } }),
  ];
  for (const entry of entries)
    for (const text of [auditRow(entry), auditText(entry), describeAudit(entry)])
      assert.ok(!text.includes('hunter'), text);
  // Only the hidden part differs: it says it changed.
  const [, set] = auditDetail(entries[0]).changes;
  assert.deepEqual([set.before, set.after], ['https://ana:•••@example.com/x?token=•••', 'Changed, value not shown']);
});

test('a record is named by its entry, and an entry from before that still reads', () => {
  const said = (action, after) => describeAudit(e(action, null, after));
  assert.equal(said('warning.resolve', { tag: 'dc1.friction' }), 'Resolved a warning on dc1.friction');
  assert.equal(said('warning.resolve', {}), 'Resolved a warning');
  assert.equal(said('detector.run', { name: 'friction' }), 'Ran the detector friction');
  assert.equal(said('sweep.cancel', { model: 'cell-swelling' }), 'Cancelled a sweep of cell-swelling');
  const role = e('member.role', { name: 'Eva', role: 'engineer' }, { name: 'Eva', role: 'viewer' });
  assert.equal(describeAudit(role), 'Changed the role of Eva from Engineer to Viewer');
});

test('a Teams webhook replaced on the same host shows as changed', () => {
  assert.deepEqual(auditDetail(e('model.change', null, { token_replaced: false })).changes, []);
  const channel = { configured: true, host: 'acme.webhook.office.com', on_raised: true, problem: null };
  assert.deepEqual(auditDetail(e('notification.teams', channel, { ...channel, webhook_replaced: true })).changes, [
    { field: 'webhook address', before: 'Set, value not shown', after: 'Changed, value not shown' },
  ]);
});

test('the row escapes what was typed and says how many changes it leaves to the CSV', () => {
  const html = auditRow(e('app.update', { name: '<b>a' }, { name: '<img src=x>' }));
  assert.ok(!html.includes('<img') && !html.includes('<b>a'));
  // Everything an entry holds: a field's name, what stayed the same, the record and the request.
  const x = '<img src=x>';
  const all = auditRow({
    ...e('app.update', { [x]: 1, name: x, config: { [x]: 1 } }, { [x]: 2, name: x, config: { [x]: 2 } }),
    action: x,
    entity_id: x,
    request_id: x,
  });
  assert.ok(!all.includes('<img'));
  assert.equal(all.match(/&lt;img/g).length, 6);
  const ops = Array.from({ length: 130 }, (_, i) => ({ kind: 'removeEdge', id: `edge-${i}` }));
  const many = auditRow(e('ontology.stage', null, { ops }));
  assert.equal(many.match(/<dt>/g).length, 100);
  assert.match(many, /30 more changes, in the CSV export\./);
  assert.match(auditText(e('ontology.stage', null, { ops })), /edge-129/);
});

// Every action a site's log can hold: in the API's sources, as the first argument of ctx.audit, or
// `action=` of audit.record (audit.record_org's belong to the organisation, not to a site's log).
function siteActions() {
  const dir = new URL('../api/src/tiles_api/', import.meta.url);
  const found = new Set(['recommendation.approve', 'recommendation.reject', 'work_order.export_again']); // built in code
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.py'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/ctx\.audit\(\s*"([a-z_.]+)"/g)) found.add(m[1]);
    for (const m of src.matchAll(/audit\.record\([^)]*?action="([a-z_.]+)"/gs)) found.add(m[1]);
    // A choice in place ("a" if again else "b"): the first is above, the last after `else`.
    for (const m of src.matchAll(/ctx\.audit\(\s*"[a-z_.]+" if \w+ else "([a-z_.]+)"/g)) found.add(m[1]);
  }
  return [...found].sort();
}

test('every action the API audits on a site reads as a sentence, in English and German', () => {
  const actions = siteActions();
  assert.ok(actions.length > 70, `only ${actions.length} actions found`);
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  try {
    for (const code of ['en', 'de']) {
      setLocale(code);
      const raw = actions.filter((a) => describeAudit(e(a, null, { name: 'N' })).startsWith(a));
      assert.deepEqual(raw, [], code);
      const messages = JSON.parse(readFileSync(new URL(`../js/i18n/${code}.json`, import.meta.url), 'utf8'));
      const own = actions.filter((a) => a !== 'signal.update' && a !== 'signal.quality_check');
      const missing = own.filter((a) => !messages[`settings.audit.action.${a.replaceAll('.', '_')}`]);
      assert.deepEqual(missing, [], code); // German's own, not English in its place
    }
    const role = e('member.role', { role: 'engineer' }, { role: 'viewer' });
    assert.equal(describeAudit(role), 'Rolle eines Mitglieds von Engineer zu Betrachter geändert');
    assert.match(auditRow(role), /Vorher<\/span> Engineer.*Nachher<\/span> Betrachter/s);
  } finally {
    setLocale('en');
  }
});
