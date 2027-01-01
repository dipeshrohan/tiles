// DOM helpers that need no DOM: the page a hash names.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { routeOf, escTag } from '../js/lib/dom.ts';
import { fileTable } from '../js/lib/ui.ts';

test('routeOf reads the page a hash names as the router does', () => {
  assert.equal(routeOf('#/warnings'), 'warnings');
  assert.equal(routeOf('#/Settings'), 'settings');
  assert.equal(routeOf('#/insights/12'), 'insights');
  assert.equal(routeOf('#/explorer?signals=a,b'), 'explorer');
  assert.equal(routeOf('#warnings'), 'warnings');
  assert.equal(routeOf(''), 'home');
  assert.equal(routeOf('#/'), 'home');
});

test('a tag may break after its dots and underscores, and is escaped (U6.05)', () => {
  assert.equal(escTag('dc01.shot_ph'), 'dc01.<wbr>shot_<wbr>ph');
  assert.equal(escTag('<b>.xy'), '&lt;b&gt;.<wbr>xy');
  assert.equal(escTag('friction_force_n'), 'friction_<wbr>force_n'); // no letter alone on a line
  assert.equal(escTag('charge@1.0.0'), 'charge@<wbr>1.0.0'); // a number stays whole
  assert.equal(escTag('a'.repeat(24)), 'a'.repeat(24));
  assert.equal(escTag('a'.repeat(25)), `${'a'.repeat(12)}<wbr>${'a'.repeat(12)}<wbr>a`);
});

test("a file's table names each value when it has more columns than paper holds, all escaped (U6.05)", () => {
  const few = fileTable(['a<', 'b'], [['1&', '2']], 'small');
  assert.ok(few.includes('<table class="file first-stays small">'));
  assert.ok(few.includes('<th>a&lt;</th><th>b</th>'));
  assert.ok(few.includes('<td>1&amp;</td><td>2</td>'));
  const names = ['x_1', 'b', 'c', 'd', 'e', 'f', '<g>'];
  const many = fileTable(names, [['1']]);
  assert.ok(many.includes('<table class="file first-stays  many">'));
  assert.ok(many.includes('<td><b class="on-paper">x_<wbr>1</b>1</td>'));
  assert.ok(many.includes('<td><b class="on-paper">&lt;g&gt;</b></td>'));
});
