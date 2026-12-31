// The coverage of a place (T7.01): each machine under it with what watches it and what is missing. In the
// Plant page's own file of cards; js/views/plant.ts asks for it and draws its head and its shape until then.
import type { Coverage, CoverageGap } from './api.ts';
import { esc, escTag, fmt } from './dom.ts';
import { t } from './i18n.ts';
import { button, table } from './ui.ts';

const GAP_LABEL: Record<CoverageGap, () => string> = {
  signal_nodes: () => t('plant.coverage.gap.signalNodes'),
  linked_tags: () => t('plant.coverage.gap.linkedTags'),
  detector: () => t('plant.coverage.gap.detector'),
  event_stream: () => t('plant.coverage.gap.eventStream'),
};

// `cut`: on a phone the `first` machines only (css), until every one (`whole`) is asked for.
export function coverageBody(
  shown: Coverage,
  link: (machine: string) => string,
  cut: { first: number; whole: boolean } | null,
): string {
  if (!shown.machines.length) return `<p class="small soft">${esc(t('plant.coverage.noMachines'))}</p>`;
  const rows = shown.machines
    .map((m) => {
      const gaps = m.missing.length
        ? m.missing.map((g) => `<span class="badge warn">${esc(GAP_LABEL[g]())}</span>`).join(' ')
        : `<span class="badge good">${esc(t('plant.coverage.complete'))}</span>`;
      // On a phone, "No detector" says a 0 too.
      const count = (n: number): string =>
        `<td${!n && m.missing.includes('detector') ? ' data-said' : ''}>${esc(fmt(n))}</td>`;
      const events = m.event_streams.length
        ? escTag(m.event_streams.map((e) => e.tag).join(', '))
        : `<span class="soft">${esc(t('plant.coverage.noEvents', { asset: m.asset }))}</span>`;
      return `<tr data-key="${esc(m.id)}">
          <td><a href="${link(m.id)}" data-place="${esc(m.id)}">${esc(m.label)}</a></td>
          <td>${gaps}</td>
          <td>${esc(t('plant.coverage.signalsOf', { linked: m.signals, nodes: m.signal_nodes }))}</td>
          ${count(m.detectors)}
          ${count(m.models)}
          <td class="small">${events}</td>
        </tr>`;
    })
    .join('');
  const s = shown.totals;
  return `<p class="small soft" data-coverage-summary>${esc(t('plant.coverage.summary', { covered: s.covered, machines: s.machines }))}</p>
      ${table({
        headers: [
          t('plant.coverage.machine'),
          t('plant.coverage.missing'), // on a phone, beside the machine
          t('plant.coverage.signals'),
          t('plant.coverage.detectors'),
          t('plant.coverage.models'),
          t('plant.coverage.events'),
        ],
        rowsHtml: rows,
        stacks: true,
      })}
      ${cut ? button(cut.whole ? t('plant.coverage.showFirst', { count: cut.first }) : t('plant.coverage.showAll', { count: s.machines }), { size: 'sm', class: 'phone-only mb-2', attrs: { 'data-coverage-all': true, 'aria-expanded': String(cut.whole) } }) : ''}
      <p class="small soft">${esc(t('plant.coverage.hint'))}</p>`;
}
