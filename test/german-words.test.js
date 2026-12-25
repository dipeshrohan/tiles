// Words and numbers made in code, in German (#653): quotes, decimals, units and key names.
import { afterAll, beforeAll, test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sizeText } from '../js/lib/documents.ts';
import { addCatalogue, setLocale } from '../js/lib/i18n.ts';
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
