// The audit log in words (T1.18): each entry's fields before and after, secrets never with their value.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { auditDetail, auditText, describeAudit } from '../js/lib/audit.ts';
import { auditRow } from '../js/views/settings.ts';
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
    { field: 'settings › k', before: '6', after: '8' },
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
    { field: 'status', before: 'draft' },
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
    [{ field: 'status', before: 'open', after: 'approved' }, { field: 'message', after: 'Tidy up' }, ...want],
  );
  // Staged ops keep no inverses: the value before isn't made up.
  assert.deepEqual(auditDetail(e('ontology.stage', null, { ops: [commit.ops[0]] })).changes, [
    { field: 'm2 › speed', before: undefined, after: '12' },
  ]);
  assert.deepEqual(auditDetail(e('ontology.discard', { ops: [commit.ops[3]] }, null)).changes, [
    { field: 'Line Line 9', after: 'Added' },
  ]);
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
  const [first] = auditDetail(e('x.y', { token: false }, { token: true })).changes;
  assert.deepEqual([first.before, first.after], ['Not set', 'Set, value not shown']);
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
    assert.equal(describeAudit(role), 'Rolle eines Mitglieds von engineer zu viewer geändert');
    assert.match(auditRow(role), /Vorher<\/span> engineer.*Nachher<\/span> viewer/s);
  } finally {
    setLocale('en');
  }
});
