import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { timeLeft, windowCell } from '../js/views/remaining-life.ts';
import { addCatalogue, setLocale } from '../js/lib/i18n.ts';

addCatalogue('de', JSON.parse(readFileSync(new URL('../js/i18n/de.json', import.meta.url), 'utf8')));

const c = (extra) => ({ verdict: 'wearing', hours_to_limit: 25, hours_earliest: 20, hours_latest: 31, ...extra });

describe('remaining life (T9.01)', () => {
  it('says when a component reaches its limit, with its interval', () => {
    expect(timeLeft(c({}))).toBe('In about 25 h (20 h to 31 h)');
    expect(timeLeft(c({ hours_latest: null }))).toBe('In about 25 h, at the earliest in 20 h, or maybe never');
    expect(timeLeft(c({ hours_earliest: null, hours_latest: null }))).toBe('In about 25 h');
    expect(timeLeft(c({ hours_to_limit: 0 }))).toBe('Now');
  });
  it('says when it may, never, or can’t say', () => {
    expect(timeLeft(c({ verdict: 'stable', hours_to_limit: null, hours_latest: null }))).toBe(
      'Not at this pace, but maybe in 20 h or later',
    );
    expect(timeLeft(c({ verdict: 'stable', hours_to_limit: null, hours_earliest: null, hours_latest: null }))).toBe(
      'Not at this pace',
    );
    expect(timeLeft(c({ verdict: 'not_enough_data', hours_to_limit: null }))).toBe('Not enough readings to say');
  });
  it('keeps absurd times readable', () => {
    expect(timeLeft(c({ hours_to_limit: 400, hours_earliest: 72, hours_latest: 41_666_667 }))).toBe(
      'In about 17 days (3 days to over a year)',
    );
  });
});

// #574: every case is one whole message, in English and German; never "about over a year" or
// "from 97 days". A year is 8,760 hours; past it a time is "over a year".
const YEAR = 365 * 24;
const CASES = [
  [
    'not enough readings',
    { verdict: 'not_enough_data', hours_to_limit: null },
    'Not enough readings to say',
    'Zu wenige Messwerte für eine Aussage',
  ],
  [
    'never, no interval',
    { hours_to_limit: null, hours_earliest: null, hours_latest: null },
    'Not at this pace',
    'Nicht in diesem Tempo',
  ],
  [
    'maybe, earliest within a year',
    { hours_to_limit: null, hours_earliest: 97 * 24, hours_latest: null },
    'Not at this pace, but maybe in 97 days or later',
    'Nicht in diesem Tempo, im ungünstigsten Fall aber noch 97 Tage',
  ],
  [
    'maybe, earliest past a year',
    { hours_to_limit: null, hours_earliest: YEAR + 1, hours_latest: null },
    'Not at this pace, and not within a year',
    'Nicht in diesem Tempo und auch nicht innerhalb eines Jahres',
  ],
  ['now', { hours_to_limit: 0, hours_earliest: 0, hours_latest: 0 }, 'Now', 'Jetzt'],
  ['now, no interval', { hours_to_limit: 0, hours_earliest: null, hours_latest: null }, 'Now', 'Jetzt'],
  [
    'estimate within a year',
    { hours_to_limit: 97 * 24, hours_earliest: null, hours_latest: null },
    'In about 97 days',
    'Noch etwa 97 Tage',
  ],
  [
    'estimate past a year',
    { hours_to_limit: YEAR + 1, hours_earliest: null, hours_latest: null },
    'In over a year',
    'Noch über ein Jahr',
  ],
  [
    'exactly a year is still a time',
    { hours_to_limit: YEAR, hours_earliest: null, hours_latest: null },
    'In about 365 days',
    'Noch etwa 365 Tage',
  ],
  [
    'interval within a year',
    { hours_to_limit: 25, hours_earliest: 20, hours_latest: 31 },
    'In about 25 h (20 h to 31 h)',
    'Noch etwa 25 h (20 h bis 31 h)',
  ],
  [
    'interval reaching past a year',
    { hours_to_limit: 400, hours_earliest: 72, hours_latest: 2 * YEAR },
    'In about 17 days (3 days to over a year)',
    'Noch etwa 17 Tage (3 Tage bis über ein Jahr)',
  ],
  [
    'estimate past a year, earliest within',
    { hours_to_limit: 2 * YEAR, hours_earliest: 97 * 24, hours_latest: 3 * YEAR },
    'In over a year, at the earliest in 97 days',
    'Noch über ein Jahr, frühestens 97 Tage',
  ],
  [
    'interval all past a year',
    { hours_to_limit: 2 * YEAR, hours_earliest: YEAR + 1, hours_latest: 3 * YEAR },
    'In over a year',
    'Noch über ein Jahr',
  ],
  [
    'no upper end, within a year',
    { hours_to_limit: 25, hours_earliest: 20, hours_latest: null },
    'In about 25 h, at the earliest in 20 h, or maybe never',
    'Noch etwa 25 h, frühestens 20 h, oder vielleicht nie',
  ],
  // The issue's own: "In about over a year: from 97 days, or maybe never".
  [
    'no upper end, estimate past a year',
    { hours_to_limit: 2 * YEAR, hours_earliest: 97 * 24, hours_latest: null },
    'In over a year, at the earliest in 97 days, or maybe never',
    'Noch über ein Jahr, frühestens 97 Tage, oder vielleicht nie',
  ],
  [
    'no upper end, earliest past a year',
    { hours_to_limit: 2 * YEAR, hours_earliest: YEAR + 1, hours_latest: null },
    'In over a year, or maybe never',
    'Noch über ein Jahr, oder vielleicht nie',
  ],
];

describe('remaining life: one whole message per case (#574)', () => {
  it.each(CASES)('%s, in English', (_name, extra, en) => {
    expect(timeLeft(c(extra))).toBe(en);
  });
  it.each(CASES)('%s, in German', (_name, extra, _en, de) => {
    setLocale('de');
    try {
      expect(timeLeft(c(extra))).toBe(de);
    } finally {
      setLocale('en');
    }
  });
  it('never joins a phrase into another', () => {
    for (const [, extra] of CASES) {
      const said = timeLeft(c(extra));
      expect(said).not.toMatch(/about over|from over|in over a year or later|: from/);
    }
  });
});

describe('remaining life: the planned stop', () => {
  it('names the next planned stop before the limit, or that there is none (T9.03)', () => {
    expect(windowCell(c({ window_needed: false }))).toBe('<td class="soft">–</td>');
    expect(windowCell(c({ window_needed: true, window: null }))).toContain('None before the limit');
    const stop = {
      id: 's',
      asset: null,
      starts_at: '2026-06-02T06:00:00Z',
      ends_at: '2026-06-02T08:00:00Z',
      reason: '<b>',
    };
    const cell = windowCell(c({ window_needed: true, window: stop, window_safe: true }));
    expect(cell).toContain('&lt;b&gt;, 2 Jun 2026');
    expect(cell).not.toContain('May be too late');
    expect(windowCell(c({ window_needed: true, window: stop, window_safe: false }))).toContain('May be too late');
  });
});
