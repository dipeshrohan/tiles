import { describe, expect, it } from 'vitest';
import { t } from '../js/lib/i18n.ts';
import { draftHref } from '../js/lib/work-orders.ts';
import { actionsFor, priorityLabel, sourceHtml, statusLabel } from '../js/lib/work-orders-page.ts';

describe('work orders (T9.02)', () => {
  it('lets engineers and admins act, and someone else approve a draft', () => {
    expect(actionsFor({ status: 'draft', mine: false }, 'engineer')).toEqual(['approve', 'cancel']);
    expect(actionsFor({ status: 'draft', mine: true }, 'engineer')).toEqual(['cancel']);
    expect(actionsFor({ status: 'draft', mine: true }, 'admin')).toEqual(['cancel']); // admins too
    expect(actionsFor({ status: 'approved', mine: true }, 'engineer')).toEqual(['done', 'not_needed', 'cancel']);
    expect(actionsFor({ status: 'exported', mine: false }, 'admin')).toEqual(['done', 'not_needed', 'cancel']);
    expect(actionsFor({ status: 'done', mine: false }, 'admin')).toEqual([]);
    expect(actionsFor({ status: 'draft', mine: false }, 'viewer')).toEqual([]);
  });
  it('says where it came from, its status and priority', () => {
    const graph = {
      nodes: { 'dc-1': { id: 'dc-1', type: 'Machine', label: 'Die caster', props: { asset: 'DC-01' } } },
      edges: {},
    };
    const from = (o) => sourceHtml({ asset: null, warning_id: null, signal_id: null, ...o }, graph);
    // Each with its way there: the machine, the warning, the component's readings.
    expect(from({ source: 'warning', warning_id: 'w 1', warning_tag: 'dc1.friction', asset: 'DC-01' })).toBe(
      '<a href="#/plant/dc-1">DC-01</a> · From a warning on <a href="#/warnings?show=all&amp;warning=w%201">dc1.<wbr>friction</a>',
    );
    expect(from({ source: 'remaining_life', signal_id: 's1', signal_tag: 'w1.tip' })).toBe(
      'From the remaining life of <a href="#/explorer?signal=s1">w1.<wbr>tip</a>',
    );
    // A machine the plant model doesn't have, a component that is gone: said, without a link.
    expect(from({ source: 'manual', asset: 'Press <9>' })).toBe('Press &lt;9&gt; · Drafted by hand');
    expect(from({ source: 'remaining_life', signal_tag: null })).toBe('From the remaining life of ');
    expect([statusLabel('done'), priorityLabel('high')]).toEqual(['Closed', 'High']);
  });
  it('links a draft with its title', () => {
    expect(draftHref('warning', 'w-1', 'Check dc1.friction & tip')).toBe(
      '#/work-orders?from=warning&id=w-1&title=Check+dc1.friction+%26+tip',
    );
  });
  it('says where a work order is when a step comes too late', () => {
    expect(t('api.work_order.wrong_status', { number: 3, status: 'approved' })).toBe(
      'Work order 3 is already approved, so this can’t be done to it now. Refresh to see where it is.',
    );
    expect(t('api.work_order.wrong_status', { number: 3, status: 'archived' })).toContain('is archived,');
  });
});
