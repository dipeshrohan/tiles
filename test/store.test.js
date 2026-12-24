// What this browser keeps, and what the page has when it won't (#644).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
import { clearAll, guarded, load, local, save, storedKeys } from '../js/lib/store.ts';

// A Storage as the browser's: its items are its own keys. `state` says what it refuses.
function browser(state = {}) {
  const items = {};
  const methods = {
    getItem: (k) => items[k] ?? null,
    setItem: (k, v) => {
      if (state.full) throw new Error('QuotaExceededError');
      items[k] = String(v);
    },
    removeItem: (k) => void delete items[k],
  };
  Object.setPrototypeOf(items, methods);
  const open = () => {
    if (state.blocked) throw new Error('SecurityError');
    return state.none ? null : items;
  };
  return { items, state, open };
}

test('storage that works is the browser’s: another tab’s change is read, what is removed is gone', () => {
  const b = browser();
  const kept = guarded(b.open);
  assert.equal(kept.setItem('a', '1'), true);
  assert.equal(b.items.a, '1');
  b.items.a = '2';
  assert.equal(kept.getItem('a'), '2');
  delete b.items.a; // cleared by another tab
  assert.equal(kept.getItem('a'), null);
  assert.deepEqual(kept.keys(), []);
  kept.setItem('b', '1');
  kept.removeItem('b');
  assert.deepEqual([Object.keys(b.items), kept.getItem('b')], [[], null]);
});

test('blocked, missing or full: the page has what the browser refused, and says it wasn’t kept', () => {
  for (const state of [{ blocked: true }, { none: true }, { full: true }]) {
    const kept = guarded(browser(state).open);
    assert.equal(kept.getItem('a'), null);
    assert.equal(kept.setItem('a', '1'), false);
    assert.equal(kept.getItem('a'), '1');
    assert.deepEqual(kept.keys(), ['a']);
    kept.removeItem('a');
    assert.equal(kept.getItem('a'), null);
    assert.deepEqual(kept.keys(), []);
  }
});

test('full: the newest value counts, not the old one still stored; with room again it is kept', () => {
  const b = browser();
  const kept = guarded(b.open);
  kept.setItem('a', 'old');
  b.state.full = true;
  assert.equal(kept.setItem('a', 'new'), false);
  assert.equal(b.items.a, 'old');
  assert.equal(kept.getItem('a'), 'new');
  b.state.full = false;
  assert.equal(kept.setItem('a', 'newer'), true);
  assert.equal(b.items.a, 'newer');
  b.items.a = 'theirs'; // no longer refused: another tab's change is read again
  assert.equal(kept.getItem('a'), 'theirs');
});

test('a value refused is let go once another tab stores one, and tried again when the page goes', () => {
  const b = browser({ full: true });
  const kept = guarded(b.open);
  for (const key of ['a', 'b', 'c']) kept.setItem(key, 'here');
  b.state.full = false;
  Object.assign(b.items, { a: 'theirs', b: 'theirs' });
  kept.changed('a');
  assert.deepEqual([kept.getItem('a'), kept.getItem('b')], ['theirs', 'here']);
  b.items.a = 'theirs, newer'; // since it was read here
  kept.retry(); // b and c, still refused; a is the other tab's
  assert.deepEqual({ ...b.items }, { a: 'theirs, newer', b: 'here', c: 'here' });
  b.state.full = true;
  kept.setItem('a', 'here');
  kept.setItem('b', 'here');
  for (const key of ['a', 'b', 'c']) delete b.items[key];
  kept.changed(null); // cleared by the other tab
  assert.deepEqual(kept.keys(), []);
  // A removal refused is made once the browser lets it.
  b.items.d = '1';
  b.state.blocked = true;
  assert.equal(kept.removeItem('d'), false);
  b.state.blocked = false;
  assert.equal(kept.getItem('d'), null);
  kept.retry();
  assert.equal(b.items.d, undefined);
});

test('blocked later: values stay as last seen, and one removed stays removed', () => {
  const b = browser();
  const kept = guarded(b.open);
  kept.setItem('a', '1');
  kept.setItem('b', '1');
  b.state.blocked = true;
  assert.equal(kept.getItem('a'), '1');
  kept.removeItem('a');
  assert.equal(kept.getItem('a'), null);
  assert.deepEqual(kept.keys(), ['b']);
});

test('load and save work with no storage at all (here, in Node); clearing takes only Tiles’ own', () => {
  save('x', { a: 1 });
  assert.deepEqual(load('x', null), { a: 1 });
  local.setItem('someone-else', '1');
  local.setItem('tiles:broken', '{');
  assert.equal(load('broken', 'fallback'), 'fallback');
  assert.deepEqual(storedKeys().sort(), ['broken', 'x']);
  clearAll();
  assert.deepEqual(storedKeys(), []);
  assert.equal(local.getItem('someone-else'), '1');
});

test('lint refuses the browser’s own storage outside store.ts, however it is reached', async () => {
  const eslint = new ESLint();
  const refused = async (code, filePath) => {
    const [{ messages }] = await eslint.lintText(code, { filePath });
    return messages.filter((m) => /js\/lib\/store\.ts/.test(m.message)).length;
  };
  for (const code of [
    "localStorage.getItem('a');",
    "window.localStorage.getItem('a');",
    "globalThis['sessionStorage'].clear();",
    'const { sessionStorage: s } = window;\nexport { s };',
    'export const take = (f: (s: Storage) => void) => f(sessionStorage);',
  ])
    for (const file of ['js/app.ts', 'js/views/home.ts', 'js/lib/undo.ts'])
      assert.ok((await refused(code, file)) > 0, `${file}: ${code}`);
  assert.equal(await refused("window.localStorage.getItem('a');", 'js/lib/store.ts'), 0);
}, 30_000);
