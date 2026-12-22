// DOM helpers that need no DOM: the page a hash names, a form wired once.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { onSubmit, rebind, routeOf } from '../js/lib/dom.ts';

test('routeOf reads the page a hash names as the router does', () => {
  assert.equal(routeOf('#/warnings'), 'warnings');
  assert.equal(routeOf('#/Settings'), 'settings');
  assert.equal(routeOf('#/insights/12'), 'insights');
  assert.equal(routeOf('#/explorer?signals=a,b'), 'explorer');
  assert.equal(routeOf('#warnings'), 'warnings');
  assert.equal(routeOf(''), 'home');
  assert.equal(routeOf('#/'), 'home');
});

test('onSubmit wires a form once per binding, though a part filled again asks for it again (#606)', () => {
  const form = new EventTarget();
  let listeners = 0;
  form.addEventListener = () => listeners++;
  const root = { querySelector: () => form };
  rebind();
  onSubmit(root, '#f', () => undefined);
  onSubmit(root, '#f', () => undefined);
  assert.equal(listeners, 1);
  rebind(); // the page drawn again: the last binding's listener has gone
  onSubmit(root, '#f', () => undefined);
  assert.equal(listeners, 2);
});
