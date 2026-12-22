// Labels inside a sentence (#613): each language's messages write them. German nouns keep their
// capital; English reads as it did when code lower-cased them.
import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explain } from '../js/lib/analysis.ts';
import { AGAINST } from '../js/lib/compare.ts';
import { dataTable } from '../js/lib/data-table.ts';
import { CARDS } from '../js/lib/home-cards.ts';
import { addCatalogue, formatMessage, setLocale, t } from '../js/lib/i18n.ts';
import { STEPS } from '../js/lib/onboarding.ts';
import { activityText, OUTCOMES } from '../js/lib/warnings.ts';

addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));
afterEach(() => setLocale('en'));

const resolved = (outcome) => activityText({ action: 'resolved', actor: 'eng', outcome });
const outcomes = [...Object.keys(OUTCOMES), null];
const resolvedAs = () => outcomes.map((o) => t('warnings.done.resolvedAs', { outcome: o ?? '' }));
const cards = () => CARDS.map((c) => t('home.loadingCard', { card: c.id }));
const next = () => STEPS.slice(1).map((s) => t('onboarding.next', { step: s.key }));
const compare = () =>
  Object.keys(AGAINST).map((against) => t('explorer.compare.rangesTitle', { tag: 'dc1.friction', against }));
const table = (o) =>
  dataTable({ id: `case-${o.rows === null}`, label: o.label, columns: [], key: String, empty: '', ...o });

test('German keeps the capitals of a warning’s outcome', () => {
  setLocale('de');
  assert.deepEqual(resolvedAs(), [
    'Abgeschlossen als echter Alarm',
    'Abgeschlossen als Fehlalarm',
    'Abgeschlossen als unbekannt',
    'Abgeschlossen als erledigt',
  ]);
  assert.deepEqual(outcomes.map(resolved), [
    'eng hat sie abgeschlossen: echter Alarm',
    'eng hat sie abgeschlossen: Fehlalarm',
    'eng hat sie abgeschlossen: unbekannt',
    'eng hat sie abgeschlossen: kein Ergebnis',
  ]);
});

test('German keeps the capitals of Home’s cards, the wizard’s steps and what is compared', () => {
  setLocale('de');
  assert.deepEqual(cards(), [
    'Wird geladen: meine offenen Warnungen…',
    'Wird geladen: Warnungen, die niemand übernommen hat…',
    'Wird geladen: Maschinen außerhalb des Bereichs…',
    'Wird geladen: diese Schicht…',
    'Wird geladen: Prüfungen für mich…',
    'Wird geladen: neueste Erkenntnisse…',
    'Wird geladen: Datenaktualität…',
    'Wird geladen: Edge-Agents…',
    'Wird geladen: Datenqualität…',
  ]);
  assert.deepEqual(next(), [
    'Weiter: Werk skizzieren',
    'Weiter: Edge-Agent verbinden',
    'Weiter: Tags zuordnen',
    'Weiter: erstes Dashboard öffnen',
  ]);
  assert.deepEqual(compare(), [
    'dc1.friction: dieser Zeitraum und der Zeitraum direkt davor',
    'dc1.friction: dieser Zeitraum und dieselbe Zeit einen Tag früher',
    'dc1.friction: dieser Zeitraum und dieselbe Zeit eine Woche früher',
    'dc1.friction: dieser Zeitraum und ab einem Startpunkt Ihrer Wahl',
  ]);
});

test('a table’s name and a field’s label: as they are in German, lower case in English', () => {
  const rows = [1, 2, 3];
  assert.match(table({ label: 'Audit log', rows, pageSize: 2 }), /aria-label="Pages of audit log"/);
  assert.match(table({ label: 'Edge agents', rows: null }), />Loading edge agents…</);
  assert.equal(t('forms.theLabel', { label: 'New agent name' }), 'the new agent name');
  assert.equal(t('forms.theLabel', { label: 'SMTP host' }), 'the SMTP host');
  setLocale('de');
  assert.match(table({ label: 'Audit-Log', rows, pageSize: 2 }), /aria-label="Seiten von Audit-Log"/);
  assert.match(table({ label: 'Edge-Agents', rows: null }), />Wird geladen: Edge-Agents…</);
  assert.equal(t('forms.theLabel', { label: 'Name des neuen Agents' }), 'Name des neuen Agents');
});

test('English reads as before: each label in lower case, as its own name says it', () => {
  const lower = (s) => s.toLowerCase();
  assert.deepEqual(
    resolvedAs(),
    [...Object.values(OUTCOMES).map(lower), 'done'].map((o) => `Resolved as ${o}`),
  );
  assert.deepEqual(
    outcomes.map(resolved),
    [...Object.values(OUTCOMES).map(lower), 'no outcome'].map((o) => `eng resolved it: ${o}`),
  );
  assert.deepEqual(
    cards(),
    CARDS.map((c) => `Loading ${lower(c.title)}…`),
  );
  assert.deepEqual(
    next(),
    STEPS.slice(1).map((s) => `Next: ${lower(s.title)}`),
  );
  assert.deepEqual(
    compare(),
    Object.values(AGAINST).map((k) => `dc1.friction: this range and ${lower(t(k))}`),
  );
  assert.equal(
    t('quality.dumbbell.xLabel', { variable: 'Dry-room dew point', unit: '°C' }),
    'Average dry-room dew point (°C)',
  );
  const finding = { segment: 'anode', label: 'Front stock tension', effect: 2, ngMean: 9, okMean: 5, unit: 'N' };
  assert.match(explain([finding])[0].text, /^Anode: failed batches ran front stock tension too high/);
});

test('{label, lower} is a value of its own: an abbreviation stays, a missing one is empty', () => {
  assert.equal(formatMessage('the {x, lower}', { x: 'PLC name' }), 'the PLC name');
  assert.equal(formatMessage('the {x, lower}', { x: 'Name of a PLC' }), 'the name of a PLC');
  assert.equal(formatMessage('the {x, lower}', {}), 'the ');
});
