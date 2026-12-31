// UX analytics on the Settings page (U1.09): organisation admins turn it on or off; site admins see
// the counts. What is recorded is said here, where it is turned on.
import { esc, fmt, bound } from '../lib/dom.ts';
import type { UxSummary } from '../lib/api.ts';
import type { Context } from './types.ts';
import { shownTo, viewer } from './org-sign-in.ts';
import { emptyState, loadFailed, skeleton, table } from '../lib/ui.ts';
import { t, type MessageKey } from '../lib/i18n.ts';

const KIND_LABELS: Record<UxSummary['counts'][number]['kind'], MessageKey> = {
  page: 'ux.kind.page',
  task: 'ux.kind.task',
  palette: 'ux.kind.palette',
  help: 'ux.kind.help',
  error: 'ux.kind.error',
};

// The person and API each setting was drawn for: for another it is asked again. Drawn empty and filled
// in bindUx: a skeleton in the page's HTML is never drawn the same twice, so it was emptied as the page
// was drawn again (#620).
const drawnFor = new WeakMap<HTMLElement, string>();
// Each reading of the setting takes the next number, and each change of the switch once it is sent: an
// answer is shown on the switch only while its number is the last, so never over a later one or a click.
const turns = new WeakMap<HTMLElement, number>();
function nextTurn(setting: HTMLElement): number {
  const n = (turns.get(setting) ?? 0) + 1;
  turns.set(setting, n);
  return n;
}

export function uxCard(ctx: Context): string {
  return `<div class="card stack gap-3 span-all" id="ux-analytics"${shownTo.has(viewer(ctx, 'ux')) ? '' : ' hidden'}>
      <h2>${esc(t('ux.title'))}</h2>
      <p class="small soft">${esc(t('ux.lead'))}</p>
      <div data-ux-setting aria-live="polite" data-morph="if-changed"></div>
      <div data-ux-counts aria-live="polite" data-morph="if-changed"></div>
    </div>`;
}

export function countsHtml(s: UxSummary): string {
  if (!s.counts.length)
    return emptyState({
      compact: true,
      level: 3,
      title: t('ux.emptyTitle', { days: s.days }),
      body: s.enabled ? t('ux.emptyOn') : t('ux.emptyOff'),
    });
  const rows = s.counts
    .map(
      (c) =>
        `<tr><td>${esc(t(KIND_LABELS[c.kind]))}</td><td><code>${esc(c.name)}</code></td><td class="num">${fmt(c.events)}</td><td class="num">${fmt(c.sessions)}</td></tr>`,
    )
    .join('');
  return `<p class="small" data-ux-sessions>${esc(t('ux.sessions', { sessions: fmt(s.sessions), count: s.sessions, days: s.days }))}</p>
    ${table({ headers: [t('ux.head.kind'), t('ux.head.name'), t('ux.head.events'), t('ux.head.sessions')], rowsHtml: rows, stacks: { name: 1 } })}`;
}

export async function bindUx(root: HTMLElement, ctx: Context): Promise<void> {
  const card = root.querySelector<HTMLElement>('#ux-analytics');
  const setting = root.querySelector<HTMLElement>('[data-ux-setting]');
  const counts = root.querySelector<HTMLElement>('[data-ux-counts]');
  const api = ctx.api;
  const site = ctx.ontology.site;
  if (!card || !setting || !counts || !api) return;
  const siteAdmin = ctx.ontology.role === 'admin' && site !== null;
  const who = viewer(ctx, 'ux');
  if (drawnFor.get(setting) !== who) {
    drawnFor.set(setting, who);
    setting.innerHTML = skeleton.text(1, t('ux.loading'));
  }
  // The switch is kept as the page is drawn again; its words follow the language (#653).
  const words = setting.querySelector('[data-ux-words]');
  if (words) words.textContent = t('ux.toggle');
  const showCounts = async () => {
    if (!siteAdmin || !site) return;
    if (!counts.childElementCount) counts.innerHTML = skeleton.table(3, 4, t('ux.loadingCounts')); // else kept while asked again
    try {
      counts.innerHTML = countsHtml(await api.ux.summary(site.id, 30));
    } catch {
      counts.innerHTML = loadFailed(t('ux.countsName'));
    }
  };
  // On the setting, before anything is awaited: the switch is kept as the page is drawn again.
  setting.addEventListener(
    'change',
    (e) => {
      const box = e.target as HTMLInputElement;
      const wanted = box.checked;
      box.disabled = true; // while it is sent, no answer is shown on it
      api.org
        .setUxAnalytics(wanted)
        .then(
          (r) => {
            box.checked = r.enabled;
            document.dispatchEvent(new CustomEvent('tiles:ux-setting', { detail: { enabled: r.enabled } }));
            ctx.toast(t(r.enabled ? 'ux.turnedOn' : 'ux.turnedOff'), {
              type: 'success',
              description: t('ux.otherTabs'),
            });
            void showCounts();
          },
          () => (box.checked = !wanted), // the client showed why
        )
        .finally(() => {
          box.disabled = false;
          nextTurn(setting); // what was read meanwhile may be from before it
        });
    },
    { signal: bound() },
  );

  const orgAdmin = await api.org.me().then(
    (o) => o.admin,
    () => false,
  );
  if (!card.isConnected || drawnFor.get(setting) !== who) return;
  if (!orgAdmin && !siteAdmin) return card.remove();
  shownTo.add(who);
  card.hidden = false;

  if (!orgAdmin) {
    // Site admins see whether it is on; their organisation's admins decide.
    const on = site ? (await api.ux.enabled(site.id).catch(() => ({ enabled: false }))).enabled : false;
    setting.innerHTML = `<p class="small">${esc(t(on ? 'ux.on' : 'ux.off'))} ${esc(t('ux.orgDecides'))}</p>`;
    return showCounts();
  }
  // Asked again each time the page is drawn: it may have been changed in another tab. The switch there is
  // kept (its focus too) and only follows the answer.
  const turn = nextTurn(setting);
  const on = await api.org.uxAnalytics().then(
    (r) => r.enabled,
    () => null,
  );
  if (drawnFor.get(setting) !== who) return;
  const box = setting.querySelector<HTMLInputElement>('[data-ux-enabled]');
  if (!box)
    setting.innerHTML =
      on === null
        ? loadFailed(t('ux.settingName'), 3, true)
        : `<label class="row gap-2"><input type="checkbox" name="ux-enabled" data-ux-enabled ${on ? 'checked' : ''} /> <span data-ux-words>${esc(t('ux.toggle'))}</span></label>`;
  else if (on !== null && !box.disabled && turns.get(setting) === turn) box.checked = on;
  return showCounts();
}
