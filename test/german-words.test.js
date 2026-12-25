// Words and numbers made in code, in German (#653): quotes, decimals, units and key names.
import { afterAll, beforeAll, test } from 'vitest';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ask, suggestions } from '../js/lib/copilot.ts';
import { generateCutterBatches, generateWeldPower, seedOntology } from '../js/lib/data.ts';
import { sizeText } from '../js/lib/documents.ts';
import { addCatalogue, setLocale } from '../js/lib/i18n.ts';
import { workingGraph } from '../js/lib/ontology.ts';
import { generateShotHistory } from '../js/lib/physics.ts';
import { describeChanges } from '../js/lib/review.ts';
import { keyLabel, shortcutsHtml } from '../js/lib/shortcuts.ts';

beforeAll(() => {
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  setLocale('de');
});
afterAll(() => setLocale('en'));

test('a change request quotes values as the page’s language does', () => {
  const head = { nodes: { p: { id: 'p', type: 'Machine', label: 'P1', props: { vendor: 'Acme' } } }, edges: {} };
  const text = (op) => describeChanges(head, [op])[0].text;
  assert.equal(text({ kind: 'setProp', id: 'p', key: 'vendor', value: 'Bosch' }), 'P1 · vendor: „Acme“ → „Bosch“');
  const node = { id: 't', type: 'Signal', label: 'Temp', props: { unit: '°C' } };
  assert.equal(text({ kind: 'addNode', node }), 'Signal „Temp“ (unit „°C“)');
  assert.equal(text({ kind: 'removeNode', id: 'p' }), 'Machine „P1“');
});

test('a file’s size has the language’s decimal mark', () => {
  assert.equal(sizeText(3.5 * 1024 * 1024), '3,5 MB');
});

test('keys are named as German keyboards print them', () => {
  assert.deepEqual(['Ctrl', 'K'].map(keyLabel), ['Strg', 'K']);
  assert.equal(keyLabel('Shift'), 'Umschalt');
  assert.doesNotMatch(shortcutsHtml({ title: (p) => p }, false), /Ctrl|Shift/);
});

test('quotation marks come from the catalogue: none written in the code, none English in the German', () => {
  const js = new URL('../js/', import.meta.url);
  const sources = readdirSync(js, { recursive: true }).filter((f) => f.endsWith('.ts'));
  assert.ok(sources.length > 100, `${sources.length} files`);
  const code = (f) => readFileSync(new URL(f, js), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual(
    sources.filter((f) => /[“”„]/.test(code(f))),
    [],
  );
  const de = Object.entries(JSON.parse(readFileSync(new URL('i18n/de.json', js), 'utf8')));
  // „…“: closed by the mark that opens an English quotation.
  const wrong = de.filter(([, said]) => said.replace(/„[^„“”]*“/g, '').match(/[„“”]/));
  assert.deepEqual(wrong, []);
});

test('the built-in copilot’s answers have decimal commas', () => {
  const ctx = {
    graph: workingGraph(seedOntology()),
    batches: generateCutterBatches(),
    weld: generateWeldPower(),
    shots: generateShotHistory(),
  };
  setLocale('en');
  const asked = suggestions(); // it knows its questions by their English words
  setLocale('de');
  const answers = asked.map((q) => ask(q, ctx));
  const said = answers.map((a) => JSON.stringify([a.steps, a.text]));
  assert.ok(said.filter((s) => /\d,\d/.test(s)).length >= 2, 'numbers with decimals to look at');
  // 1.600 is a German thousand; 1.6 and 1.65 are English.
  assert.deepEqual(
    said.flatMap((s) => s.match(/.{0,30}\d\.\d{1,2}(?!\d).{0,20}/g) ?? []),
    [],
  );
});
