// What a warning says is wrong (#687): from what the data says of its signal, never a meaning made up.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addCatalogue, setLocale } from '../js/lib/i18n.ts';
import { MODEL_WORDS, problemOf, withoutMachine } from '../js/lib/warning-words.ts';

const said = (over, label) =>
  problemOf({ detector: 'dc04-crimp-force', signal_tag: 'dc04.force', side: 'above', asset: 'DC-04', ...over }, label);
const sag = {
  signal_tag: 'dc01-accumulator-charge.sag',
  signal_source: 'model:accumulator-charge@1.0.0',
  signal_description: "the window's median excess build-up time",
  detector: 'dc01-accumulator-charge',
  asset: 'DC-01',
};

test("a built-in model's output is said in words, in the page's language", () => {
  assert.equal(said(sag), 'Shot accumulator: pressure builds up too slowly');
  addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
  setLocale('de');
  try {
    assert.equal(said(sag), 'Druckspeicher: Druck baut sich zu langsam auf');
  } finally {
    setLocale('en');
  }
});

test('only as its model describes it: another meaning, or the other way, is told in its own words', () => {
  assert.equal(said({ ...sag, signal_description: 'Something else' }), 'Accumulator charge: higher than usual');
  assert.equal(said({ ...sag, side: 'below' }), 'Accumulator charge: lower than usual');
  // An organisation's own model with an output of that name, and an API that doesn't send the source.
  assert.equal(said({ ...sag, signal_source: 'model:ours@1.0.0' }), 'Accumulator charge: higher than usual');
  assert.equal(
    said({ ...sag, signal_source: undefined, signal_description: undefined }),
    'Accumulator charge: higher than usual',
  );
});

test("each model's words are for what the API's model says its output is", () => {
  const source = ['plunger', 'failure_modes']
    .map((f) => readFileSync(new URL(`../api/src/tiles_api/models/${f}.py`, import.meta.url), 'utf8'))
    .join('\n');
  for (const [output, [description]] of Object.entries(MODEL_WORDS)) {
    const [model, port] = output.split('.');
    const spec = source.slice(source.indexOf(`key="${model}"`));
    assert.ok(source.includes(`key="${model}"`), model);
    const own = new RegExp(`Port\\(\\s*"${port}",\\s*"[^"]*",\\s*"([^"]*)"`).exec(spec)?.[1];
    assert.equal(own, description, output);
  }
});

test("else the signal's name in the plant model, its description, or its detector's name", () => {
  const described = { signal_source: 'edge:a', signal_description: 'DC-04 shot accumulator pressure' };
  assert.equal(said(described, 'DC-04 die temperature'), 'Die temperature: higher than usual');
  assert.equal(said(described), 'Shot accumulator pressure: higher than usual');
  assert.equal(said({ signal_source: 'edge:a', signal_description: ' ' }), 'Crimp force: higher than usual');
  assert.equal(said({ detector: 'Too hot at the gate', side: 'below' }), 'Too hot at the gate: lower than usual');
});

test("a name leaves out its machine, and only its machine's", () => {
  assert.equal(withoutMachine('dc04-crimp-force', 'DC-04'), 'crimp-force');
  assert.equal(withoutMachine('ST-10 tension', 'ST-1'), 'ST-10 tension');
  assert.equal(withoutMachine('DC-04', 'DC-04'), 'DC-04');
  assert.equal(withoutMachine('DC-04 pressure', null), 'DC-04 pressure');
});
