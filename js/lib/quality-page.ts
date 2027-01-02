// Process & quality's content, in js/page-quality.js (pages.ts): which process variables go with failed
// electrode sheets, and a welder tip's wear, on the demo plant's data. Its head, and the switch between
// pooled and split by material, are in js/views/quality.ts.
import { correlationFinder, explain, wearCheck } from './analysis.ts';
import { CUTTER_VARIABLES, type CutterVariable } from './data.ts';
import { mean } from './stats.ts';
import { dumbbell, toFit, hbars, lineChart } from './svg.ts';
import { esc, fmt, need, signed, bound } from './dom.ts';
import type { Material } from './types.ts';
import type { Context } from '../views/types.ts';
import { term } from './ui.ts';
import { t, tHtml } from './i18n.ts';
import { signedNumber } from './format.ts';

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const uiState = (ctx: Context) =>
  ctx.ui<{ split: boolean; variable: CutterVariable }>('quality', { split: true, variable: 'tension' });

export function render(ctx: Context): string {
  const ui = uiState(ctx);
  const rows = ctx.state.batches;
  const findings = correlationFinder(rows, CUTTER_VARIABLES, { splitBy: ui.split ? 'material' : null });
  const top = explain(findings);

  const v = CUTTER_VARIABLES.find((x) => x.key === ui.variable) ?? CUTTER_VARIABLES[0]!;
  const materials: Material[] = ['anode', 'cathode'];
  const dumb = materials.map((m) => {
    const sub = rows.filter((r) => r.material === m);
    return {
      label: t('quality.sheet', { material: m }),
      sub: m === 'anode' ? t('quality.anodeSub') : t('quality.cathodeSub'),
      a: mean(sub.filter((r) => r.ng).map((r) => r[v.key])),
      b: mean(sub.filter((r) => !r.ng).map((r) => r[v.key])),
    };
  });
  const all = dumb.flatMap((d) => [d.a, d.b]);
  const pad = (Math.max(...all) - Math.min(...all)) * 0.25 || 1;

  const effects = findings.slice(0, 8).map((f) => ({
    label: `${ui.split ? `${cap(f.segment)} · ` : ''}${f.label}`,
    value: f.effect,
    color: Math.abs(f.effect) >= 0.8 ? 'var(--bad)' : 'var(--line-strong)',
  }));

  const { series, swapAt, wearStart } = ctx.state.weld;
  const cat = wearCheck(series, 'cathode', { until: swapAt });
  const an = wearCheck(series, 'anode', { until: swapAt });
  const threshold = cat.baseline * 1.05;
  const crossed = series.findIndex((p, h) => h < swapAt && p.cathode > threshold);
  const warnHours = crossed >= 0 ? swapAt - crossed : 0;

  return `
    <div class="grid g-fit mb-4">
      <div class="card">
        <div class="card-head"><h2>${esc(t('quality.effects.title'))}</h2><p>${tHtml('quality.effects.hint', { d: term('cohens-d') })}</p></div>
        ${toFit('effects', 480, (width) => hbars({ items: effects, width, left: 200, title: t('quality.effects.chartTitle'), format: (x) => signedNumber(x, 2) }))}
        ${ui.split ? '' : `<p class="small soft mt-2">${tHtml('quality.effects.pooled', { link: `<a href="#/quality" data-split="1">${esc(t('quality.effects.splitLink'))}</a>` })}</p>`}
      </div>
      <div class="stack">
        ${
          top.length
            ? top
                .map(
                  (f) => `<div class="callout"><div class="arrow">${f.direction === 'high' ? '▲' : '▼'}</div><div>
                    <div class="k">${esc(f.segment.toUpperCase())}</div>
                    <div class="t">${esc(t('quality.ranToo', { label: f.label, direction: f.direction }))}</div>
                    <div class="d">${esc(t('quality.delta', { delta: signed(f.delta), unit: f.unit, count: f.ngCount }))}</div></div></div>`,
                )
                .join('')
            : `<div class="card"><div class="empty">${esc(t('quality.noVariable'))}</div></div>`
        }
        ${
          top.length
            ? `<div class="card"><h3>${esc(t('quality.actions.title'))}</h3><ul class="actions-list">
                <li>${esc(t('quality.actions.limits'))}</li>
                <li>${esc(t('quality.actions.track'))}</li>
                <li>${esc(t('quality.actions.calibrate'))}</li></ul></div>`
            : ''
        }
      </div>
    </div>

    <div class="card mb-4">
      <div class="card-head">
        <div><h2>${esc(t('quality.dumbbell.title'))}</h2><p>${esc(t('quality.dumbbell.hint'))}</p></div>
        <select id="variable" aria-label="${esc(t('quality.dumbbell.variable'))}">${CUTTER_VARIABLES.map((x) => `<option value="${x.key}" ${x.key === ui.variable ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select>
      </div>
      <div class="legend mb-1_5"><span><i class="box bg-bad round"></i>${esc(t('quality.dumbbell.failed'))}</span><span><i class="box bg-muted round"></i>${esc(t('quality.dumbbell.healthy'))}</span></div>
      ${toFit('cutter', 1040, (width) => dumbbell({ rows: dumb, width, domain: [Math.min(...all) - pad, Math.max(...all) + pad], xLabel: t('quality.dumbbell.xLabel', { variable: v.label, unit: v.unit }) }))}
    </div>

    <div class="card">
      <div class="card-head">
        <div><div class="eyebrow">${esc(t('quality.wear.eyebrow'))}</div><h2>${esc(t('quality.wear.title'))}</h2>
        <p>${esc(t('quality.wear.hint'))}</p></div>
        <div class="row"><span class="badge bad">${esc(t('quality.wear.cathodeChange', { change: signed(cat.change * 100, 1) }))}</span><span class="badge">${esc(t('quality.wear.anodeChange', { change: signed(an.change * 100, 1) }))}</span></div>
      </div>
      <div class="legend mb-1_5"><span><i class="bg-bad"></i>${esc(t('quality.wear.cathodeTip'))}</span><span><i class="bg-accent"></i>${esc(t('quality.wear.anodeTip'))}</span><span><i class="box bg-band"></i>${esc(t('quality.wear.final'))}</span></div>
      ${toFit('wear', 1040, (width) =>
        lineChart({
          series: [
            { values: series.map((s) => s.anode), color: 'var(--accent)', label: t('quality.wear.series.anode') },
            {
              values: series.map((s) => s.cathode),
              color: 'var(--bad)',
              width: 2,
              label: t('quality.wear.series.cathode'),
            },
          ],
          bands: [{ from: swapAt - 24, to: swapAt, color: 'var(--band)' }],
          markers: [{ x: swapAt, label: t('quality.wear.swap'), color: 'var(--soft)' }],
          xFormat: (h) => `${h}h`,
          yLabel: t('quality.wear.yLabel'),
          title: t('quality.wear.chartTitle'),
          width,
          height: 260,
        }),
      )}
      <div class="grid g2 mt-3">
        <div><h3>${esc(t('quality.wear.action'))}</h3><p class="soft">${tHtml('quality.wear.actionText', { and: `<i>${esc(t('quality.wear.and'))}</i>`, wear: term('wear', t('term.wear')), hour: wearStart })}</p></div>
        <div class="kpi"><div class="label">${esc(t('quality.wear.kpi'))}</div><div class="value">${fmt(warnHours)} h</div><div class="note">${esc(t('quality.wear.kpiNote', { threshold: fmt(threshold) }))}</div></div>
      </div>
    </div>`;
}

export function bind(root: HTMLElement, ctx: Context): void {
  const ui = uiState(ctx);
  const select = need<HTMLSelectElement>(root, '#variable');
  select.addEventListener(
    'change',
    () => {
      const chosen = CUTTER_VARIABLES.find((x) => x.key === select.value);
      if (chosen) ui.variable = chosen.key;
      ctx.rerender();
    },
    { signal: bound() },
  );
}
