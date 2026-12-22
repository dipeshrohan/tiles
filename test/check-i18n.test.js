import { test } from 'vitest';
import assert from 'node:assert/strict';
import { check, findLowered, findText, htmlKeys, pieces } from '../scripts/check-i18n.js';

const found = (src) => findText(src).map((f) => f.text);

test('text between tags, and in the attributes people read, is found', () => {
  assert.deepEqual(found('const a = `<h2>Saved views</h2><p class="small soft">${x}</p>`;'), ['Saved views']);
  assert.deepEqual(found('const a = `<button aria-label="Remove the filter">×</button>`;'), ['Remove the filter']);
  assert.deepEqual(found('const a = `<p>${n} warnings waiting</p>`;'), ['warnings waiting']);
  assert.deepEqual(found("const a = `<span>${t('x.y')}</span>`;"), []);
});

test('quoted sentences and labels are found; code, classes and keys are not', () => {
  assert.deepEqual(found("toast('Profile saved');"), ['Profile saved']);
  assert.deepEqual(found("button('Refresh', { size: 'sm' });"), ['Refresh']);
  assert.deepEqual(found("const cls = 'btn sm ghost'; const k = 'warnings.title'; type T = 'Machine';"), []);
  assert.deepEqual(found('const x: Promise<Map<string, number>> = load(); // Some comment here'), []);
  assert.deepEqual(found("toast('Shown anyway'); // i18n-ok"), []);
});

test('template literals are read in parts around their expressions', () => {
  const p = pieces('`<b>${a ? `x ${b}` : "y"}</b> done`');
  assert.deepEqual(
    p.map((x) => x.text),
    ['<b>', 'x ', '', 'y', '</b> done'],
  );
});

test("index.html's data-i18n attributes count as using their keys", () => {
  const html =
    '<a data-skip data-i18n="app.static.skip">Skip</a><nav aria-label="Pages" data-i18n-label="app.static.pages"></nav><b data-i18n-tooltip="x.y" data-x="no.key"></b>';
  assert.deepEqual([...htmlKeys(html)], ['app.static.skip', 'app.static.pages', 'x.y']);
});

const lowered = (src) => findLowered(src).map((f) => f.line);

test('words lower-cased on their way to the page are found (#613)', () => {
  for (const src of [
    // A translated text, whatever becomes of it.
    "const a = t('x.y').toLowerCase();",
    'say(t(KEYS[k]).toLocaleLowerCase());',
    // Into a message's values, esc(), markup or a component.
    "t('done.as', { outcome: OUTCOMES[o].toLowerCase() });",
    "t('done.as', { outcome: o ? OUTCOMES[o]?.toLowerCase() : '' });",
    'const a = `<p>${esc(def.title.toLowerCase())}</p>`;',
    'const a = `<p>${def.title.toLowerCase()}</p>`;',
    'badge(status.label.toLowerCase());',
    'ctx.toast(`${what.toLowerCase()}: ${n}`);',
    'el.textContent = o.label.toLowerCase();',
    'el.title = o.label.toLowerCase();',
    "const low = s.toLowerCase(); el.setAttribute('aria-label', low);",
    "const a = '<p>' + s.toLowerCase() + '</p>';",
    'announce(o.label.toLowerCase());',
    // Only the first letter, or by a replacement.
    "t('x.y', { label: s.charAt(0).toLowerCase() + s.slice(1) });",
    "t('x.y', { label: s.replace(/^./, (c) => c.toLowerCase()) });",
    "t('x.y', { label: inSentence(s) });",
    // Through a const, a let or a function of the file.
    "function f(o) { const word = OUTCOMES[o].toLowerCase(); return t('x.y', { word }); }",
    "function f(o) { let word = ''; word = OUTCOMES[o].toLowerCase(); return t('x.y', { word }); }",
    "const lower = (s) => s.toLowerCase(); t('x.y', { label: lower(a) });",
    "function lower(s) { return s.toLowerCase(); } t('x.y', { label: lower(a) });",
  ])
    assert.deepEqual(lowered(src), [1], src);
});

test('text lower-cased to search, compare or name something is left alone (#613)', () => {
  for (const src of [
    'const hits = all.filter((n) => n.label.toLowerCase().includes(q.toLowerCase()));',
    "const same = t('x.y').toLowerCase() === typed.toLowerCase();",
    "if (t('x.y').toLowerCase().startsWith(q)) go();",
    'const yes = TRUE.has(cell.toLowerCase());',
    "el.setAttribute('data-kind', kind.toLowerCase());",
    "const key = 'x-' + kind.toLowerCase(); save(key);",
    "const id = label.toLowerCase().replace(/[^a-z]+/g, '-'); save({ id });",
    "const q = s.toLowerCase(); const f = (q) => t('x.y', { q }); list.filter((n) => n.includes(q));",
    "function a() { const w = s.toLowerCase(); return w === x; } function b() { const w = s; return t('x.y', { w }); }",
    "t('x.y', { slug: typed.toLowerCase() }); // i18n-ok: typed, not words",
  ])
    assert.deepEqual(lowered(src), [], src);
});

test('the stylesheet may not change the case of words either (#613)', () => {
  const css = '.a { color: red }\n.b { text-transform: lowercase }\n.c {\n  text-transform: capitalize;\n}';
  assert.deepEqual(check(css), [
    'css/styles.css:2: changes the case of translated words (#613)',
    'css/styles.css:4: changes the case of translated words (#613)',
  ]);
});

test('the repository passes its own check', () => {
  assert.deepEqual(check(), []);
});

test('a translation keeps English’s values, plurals and selects (U6.03)', async () => {
  const { shape } = await import('../scripts/check-i18n.js');
  const en = '{count, plural, one {# signal for {name}} other {# signals for {name}}}';
  assert.equal(shape('{count, plural, one {# Signal für {name}} other {# Signale für {name}}}'), shape(en));
  // A plural's options are the language's own: Polish has few and many; the number must stay said.
  const { pluralProblems } = await import('../scripts/check-i18n.js');
  const pl =
    '{count, plural, one {# sygnał dla {name}} few {# sygnały dla {name}} many {# sygnałów dla {name}} other {# sygnału dla {name}}}';
  assert.equal(shape(pl), shape(en));
  assert.deepEqual(pluralProblems(pl, 'pl'), []);
  assert.deepEqual(pluralProblems('{count, plural, one {# Signal} few {# Signale}}', 'de'), [
    '{count} has no "other"',
    '{count}: "few" isn\'t a plural form in de',
  ]);
  assert.notEqual(shape('{count, plural, one {Ein Signal für {name}} other {Signale für {name}}}'), shape(en)); // # dropped
  assert.notEqual(shape('{n, plural, one {# Signal für {name}} other {# Signale für {name}}}'), shape(en));
  assert.notEqual(shape('{count, plural, one {# Signal} other {# Signale}}'), shape(en)); // {name} dropped
  assert.notEqual(shape('Signale für {wer}'), shape('Signals for {name}'));
  // Each language says for itself whether a label is lower-cased in its sentence (#613).
  assert.equal(shape('{label} eingeben'), shape('Enter the {label, lower}'));
  // Moved within the sentence is fine.
  assert.equal(shape('{b} und {a}'), shape('{a} and {b}'));
});
