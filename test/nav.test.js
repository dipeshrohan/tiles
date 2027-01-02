// The menu (U3.06, js/lib/nav.ts): what each person chose, and the menu it draws.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { cleanPrefs, DEFAULT_PREFS, navHtml, recentShown, toggleFold, togglePin, visited } from '../js/lib/nav.ts';

const PAGES = ['home', 'warnings', 'signals', 'explorer', 'settings'];
const groups = [
  { id: 'g0', title: '', pages: [{ id: 'home', title: 'Home', icon: 'house' }] },
  {
    id: 'data',
    title: 'Data',
    pages: [
      { id: 'signals', title: 'Signals', icon: 'activity' },
      { id: 'explorer', title: 'Data <explorer>', icon: 'chart-line' },
    ],
  },
  { id: 'ops', title: 'Operations', pages: [{ id: 'warnings', title: 'Warnings', icon: 'triangle-alert' }] },
];

test('kept choices are checked: pages that are gone, repeats and junk are left out', () => {
  assert.deepEqual(
    cleanPrefs({ pinned: ['signals', 'gone', 'signals', 3], recent: 'x', rail: 'yes', folded: ['data', 1] }, PAGES),
    {
      folded: ['data'],
      pinned: ['signals'],
      recent: [],
      rail: false,
    },
  );
  assert.deepEqual(cleanPrefs(null, PAGES), DEFAULT_PREFS);
});

test('the last five pages, latest first; Home is not one; pins and folds toggle', () => {
  let p = DEFAULT_PREFS;
  for (const id of ['home', 'warnings', 'signals', 'explorer', 'settings', 'a', 'b', 'warnings']) p = visited(p, id);
  assert.deepEqual(p.recent, ['warnings', 'b', 'a', 'settings', 'explorer']);
  p = togglePin(togglePin(p, 'signals'), 'explorer');
  assert.deepEqual(p.pinned, ['signals', 'explorer']);
  assert.deepEqual(togglePin(p, 'signals').pinned, ['explorer']);
  assert.deepEqual(toggleFold(toggleFold(p, 'data'), 'data').folded, []);
});

test('the menu marks the page shown once, folds groups, and says its counts', () => {
  const html = navHtml({
    groups,
    active: 'signals',
    prefs: { folded: ['ops'], pinned: ['signals'], recent: ['signals', 'warnings'], rail: false },
    badges: { warnings: { count: 120, tone: 'bad', says: '120 open warnings' } },
  });
  // The menu's own link is the current page; the pinned copy isn't a second "here".
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /data-key="nav-pinned-signals"/);
  // Recent: not the page shown, nor a pinned one.
  assert.match(html, /data-key="nav-recent-warnings"/);
  assert.doesNotMatch(html, /data-key="nav-recent-signals"/);
  // Nor the page the one shown belongs to (the style guide's Settings): marked in the menu already.
  const under = navHtml({
    groups,
    active: 'styleguide',
    under: 'warnings',
    prefs: { ...DEFAULT_PREFS, recent: ['warnings'] },
    badges: {},
  });
  assert.doesNotMatch(under, /data-key="nav-recent-warnings"/);
  assert.match(under, /class="nav-link active" href="#\/warnings"/);
  // A folded group: its heading says so, its list is hidden.
  assert.match(html, /data-nav-fold="ops" aria-expanded="false" aria-controls="nav-list-ops"/);
  assert.match(html, /id="nav-list-ops" hidden/);
  // Counts over 99 shown short, said in full; titles escaped.
  assert.match(html, /aria-hidden="true">99\+<\/span><span class="sr-only">, 120 open warnings/);
  assert.match(html, /Data &lt;explorer&gt;/);
  assert.match(html, /aria-label="Unpin Signals"/);
  // The rail names each page in a tooltip.
  assert.match(
    navHtml({ groups, active: 'home', prefs: { ...DEFAULT_PREFS, rail: true }, badges: {} }),
    /data-tooltip="Signals"/,
  );
});

test('a count the API gives has its place kept until it is there, and without the API none (#687)', () => {
  const draw = (more) => navHtml({ groups, active: 'home', prefs: DEFAULT_PREFS, badges: {}, ...more });
  const rooms = (html) => html.match(/class="nav-room"/g)?.length ?? 0;
  assert.equal(rooms(draw({})), 1); // Warnings; the other pages have no count from the API
  assert.equal(rooms(draw({ badges: { warnings: { count: 3, tone: 'bad', says: '3 open warnings' } } })), 0);
  assert.equal(rooms(draw({ local: true })), 0);
});

test('without the API, the pages that need it are in a group of their own, said in words and in a tooltip (H-15)', () => {
  const marked = groups.map((g) => ({
    ...g,
    pages: g.pages.map((p) => ({ ...p, needsApi: p.id === 'signals' || p.id === 'warnings' })),
  }));
  const draw = (more) =>
    navHtml({ groups: marked, active: 'home', prefs: DEFAULT_PREFS, badges: {}, local: true, ...more });
  const local = draw();
  const group =
    local.match(/<div class="nav-section[^>]*data-key="nav-section-server">.*?<\/div><\/div><\/div>/)?.[0] ?? '';
  assert.deepEqual(group.match(/href="[^"]+"/g), ['href="#/signals"', 'href="#/warnings"']);
  assert.equal(local.match(/href="#\/(signals|warnings)"/g)?.length, 2, 'nowhere else');
  assert.match(
    group,
    /href="#\/signals" data-tooltip="Needs the Tiles API">.*?<span class="sr-only">, needs the Tiles API</,
  );
  // Folded until it is opened, which is kept; open with the page shown in it, and then it doesn't fold.
  assert.match(group, /data-nav-fold="server" aria-expanded="false"/);
  assert.match(draw({ prefs: toggleFold(DEFAULT_PREFS, 'server') }), /data-nav-fold="server" aria-expanded="true"/);
  const here = draw({ active: 'signals' });
  assert.match(here, /id="nav-list-server">.*?aria-current="page"/);
  assert.doesNotMatch(here, /data-nav-fold="server"/);
  // Pinned, outside that group, one has a plug after its name.
  assert.doesNotMatch(local, /nav-hint/);
  const pinned = draw({ prefs: togglePin(DEFAULT_PREFS, 'signals') });
  assert.equal(pinned.match(/class="nav-hint"/g)?.length, 1);
  assert.match(pinned, /data-key="nav-pinned-signals">.*?class="nav-hint"/);
  assert.doesNotMatch(local, /href="#\/explorer" data-tooltip/); // a page that works is as before
  // On the rail, the tooltip names the page too.
  const rail = navHtml({
    groups: marked,
    active: 'home',
    prefs: { ...DEFAULT_PREFS, rail: true },
    badges: {},
    local: true,
  });
  assert.match(rail, /data-tooltip="Signals: needs the Tiles API"/);
  // With the API, nothing is marked, and each page is in its own group.
  assert.doesNotMatch(
    navHtml({ groups: marked, active: 'home', prefs: DEFAULT_PREFS, badges: {} }),
    /nav-hint|nav-section-server|needs the Tiles API/i,
  );
});

test('rows on their way keep their places, as many as there were, saying nothing (#647)', () => {
  const draw = (more) => navHtml({ groups, active: 'signals', prefs: DEFAULT_PREFS, badges: {}, ...more });
  const places = (html) => html.match(/class="loading-shapes" aria-hidden="true"/g)?.length ?? 0;
  const html = draw({ waiting: { pinned: 1, views: 3, recent: 2 } });
  assert.equal(places(html), 6);
  for (const id of ['pinned', 'views', 'recent']) assert.match(html, new RegExp(`data-key="nav-section-${id}"`));
  assert.doesNotMatch(html, /data-nav-view|data-key="nav-(pinned|recent)-/); // no page or view named
  // Arrived: their places are taken, and none is left over. None there before: nothing is drawn.
  const arrived = draw({
    waiting: { views: 3 },
    views: [{ id: 'v1', name: 'Line 2', href: '#/signals', page: 'signals' }],
  });
  assert.equal(places(arrived), 0);
  assert.match(arrived, /Line 2/);
  assert.doesNotMatch(draw({ waiting: { views: 0 } }), /loading-shapes|nav-section-views/);
  assert.doesNotMatch(draw({}), /loading-shapes/);
});

test('the recent pages listed: not the page shown, the one it belongs to, nor a pinned one', () => {
  const prefs = { pinned: ['explorer'], recent: ['signals', 'explorer', 'settings', 'warnings'] };
  assert.deepEqual(recentShown(prefs, 'signals'), ['settings', 'warnings']);
  assert.deepEqual(recentShown(prefs, 'styleguide', 'settings'), ['signals', 'warnings']);
});
