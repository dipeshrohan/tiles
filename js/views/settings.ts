import { esc, escTag, field, fmt, need, onAll, onSubmit, onNavigate, routeOf, bound } from '../lib/dom.ts';
import {
  createApiClient,
  isHttpUrl,
  isTilesHealth,
  normalizeBaseUrl,
  type AuditEntry,
  type CopilotUsage,
  type Delivery,
  type EdgeAgent,
  type NotificationPrefs,
  type TeamsChannel,
} from '../lib/api.ts';
import { budgetToday, cacheShare, duration, percent, tokens, usageTotals } from '../lib/copilot-usage.ts';
import { bindOrgSignIn, orgSignInCard } from './org-sign-in.ts';
import { bindUx, uxCard } from './ux-analytics.ts';
import { bindFeedback, feedbackCard } from './feedback-admin.ts';
import type { Context, View } from './types.ts';
import { emptyState, linkButton, pageHead, skeleton, table, loadFailed } from '../lib/ui.ts';
import { helpHref } from '../lib/help.ts';
import { confirmDialog } from '../lib/overlay.ts';
import { bindTable, dataTable, type TableOptions } from '../lib/data-table.ts';
import { t, tHtml, type MessageKey } from '../lib/i18n.ts';
import { dateTime } from '../lib/format.ts';
import { auditDetail, auditText, describeAudit } from '../lib/audit.ts';
import { morph } from '../lib/morph.ts';
import { rowClicks } from '../lib/split.ts';

const AUDIT_ROWS = 200; // the latest changes, in pages of 25

// Names of files, commands and examples, written as they are.
const TEAMS_EXAMPLE = 'https://….webhook.office.com/…'; // i18n-ok
const TOKEN_FILE = 'token'; // i18n-ok
const CONFIG_FILE = 'tiles-edge.toml'; // i18n-ok
const API_EXAMPLE = 'https://tiles.example.com'; // i18n-ok

// Sign-in to the Tiles API, shown in API mode.
function accountCard(ctx: Context): string {
  const { config, signedIn } = ctx.auth;
  const { user } = ctx.state;
  let body: string;
  // An organisation with its own identity provider (T5.05) signs in through it, by its slug.
  const orgForm = `<form class="row gap-2 wrap" id="org-sign-in-form">
      <label class="field grow min-w-field">${esc(t('settings.account.orgLabel'))}<input type="text" name="org" data-label="${esc(t('settings.account.orgName'))}" value="${esc(ctx.auth.signInOrg)}" placeholder="${esc(t('settings.account.orgPlaceholder'))}" pattern="[A-Za-z0-9][A-Za-z0-9\\-]{0,62}" required /></label>
      <div class="self-end"><button class="btn" type="submit">${esc(t('settings.account.orgSubmit'))}</button></div>
    </form>`;
  if (!config) body = `<p class="small soft">${esc(t('settings.account.checking'))}</p>`;
  else if (signedIn)
    body = `<p>${tHtml(ctx.auth.signInOrg ? 'settings.account.signedInThrough' : 'settings.account.signedIn', {
      name: `<b>${esc(user.name)}</b>`,
      email: `<span class="soft">(${esc(user.email)})</span>`,
      org: `<b>${esc(ctx.auth.signInOrg)}</b>`,
    })}</p>
      <div><button class="btn" type="button" data-sign-out>${esc(t('settings.account.signOut'))}</button></div>`;
  else if (!config.enabled) body = `<p class="small soft">${esc(t('settings.account.noSignIn'))}</p>${orgForm}`;
  else
    body = `<p class="small soft">${esc(t(config.dev_identity ? 'settings.account.devUser' : 'settings.account.signInFirst'))}</p>
      <div><button class="btn primary" type="button" data-sign-in>${esc(t('settings.account.signIn'))}</button></div>${orgForm}`;
  return `<div class="card stack gap-3" id="account"><h2>${esc(t('settings.account.title'))}</h2>${body}</div>`;
}

const AUDIT_FIELDS = 100; // changes drawn for one entry; an import can stage 2,000
const auditOpen = new Set<string>(); // entries whose changes are shown

const auditSide = (label: MessageKey, value: string | undefined): string =>
  value === undefined ? '' : `<dd class="m-0"><span class="soft">${esc(t(label))}</span> ${esc(value)}</dd>`;

// What an entry changed (T1.18): each field before and after, then what it was about.
export function auditRow(e: AuditEntry): string {
  const { changes, same } = auditDetail(e);
  const shown = changes.slice(0, AUDIT_FIELDS);
  const list = shown.length
    ? `<dl class="stack gap-2 m-0">${shown
        .map(
          (c) =>
            `<div class="grid g3 gap-1"><dt><b>${esc(c.field)}</b></dt>${auditSide('settings.audit.before', c.before)}${auditSide('settings.audit.after', c.after)}</div>`,
        )
        .join('')}</dl>`
    : `<p class="m-0">${esc(t('settings.audit.noFields'))}</p>`;
  const more = changes.length - shown.length;
  const about = same.map((c) => `${c.field}: ${c.after ?? ''}`).join(', ');
  return `<tr data-key="changes-${e.id}"><td colspan="100"><div class="audit-detail stack gap-2 small break-anywhere">${list}${
    more ? `<p class="m-0">${esc(t('settings.audit.more', { count: more }))}</p>` : ''
  }${about ? `<p class="soft m-0">${esc(t('settings.audit.same', { fields: about }))}</p>` : ''}<p class="soft m-0">${tHtml(
    'settings.audit.record',
    { action: `<code>${esc(e.action)}</code>`, id: `<code>${esc(e.entity_id)}</code>` },
  )}${e.request_id ? ` · ${esc(t('settings.audit.col.request'))} <code>${esc(e.request_id)}</code>` : ''}</p></div></td></tr>`;
}

function auditCard(): string {
  return `<div class="card stack gap-3 span-all" id="audit">
      <h2>${esc(t('settings.audit.title'))}</h2>
      <p class="small soft">${esc(t('settings.audit.lead'))}</p>
      <div data-audit-rows aria-live="polite">${skeleton.table(4, 4, t('settings.audit.loading'))}</div>
    </div>`;
}

async function fillAudit(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector('[data-audit-rows]');
  const site = ctx.ontology.site;
  if (!box || !site || !ctx.api) return;
  const drawn = bound();
  try {
    const entries = await ctx.api.audit(site.id, { limit: AUDIT_ROWS });
    if (drawn.aborted) return; // drawn again meanwhile: that drawing fills the box, and listens on it once
    // A table of the latest changes (U5.02): sorted, in pages, exported as CSV.
    const o: TableOptions<AuditEntry> = {
      id: 'audit',
      label: t('settings.audit.title'),
      columns: [
        {
          key: 'at',
          label: t('settings.audit.col.when'),
          value: (e) => e.at,
          cell: (e) => esc(dateTime(e.at)),
        },
        {
          key: 'what',
          label: t('settings.audit.col.what'),
          value: (e) => describeAudit(e),
          fixed: true, // it opens the entry
          heading: true,
          cell: (e) =>
            `<button class="row-open" type="button" data-audit-entry="${e.id}" aria-expanded="${auditOpen.has(String(e.id))}">${esc(describeAudit(e))}</button>`,
        },
        { key: 'who', label: t('settings.audit.col.who'), value: (e) => e.actor_name, cell: (e) => esc(e.actor_name) },
        {
          key: 'changes',
          label: t('settings.audit.col.changes'),
          csvOnly: true,
          cell: (e) => esc(auditText(e)),
        },
        {
          key: 'request', // shown in the opened entry, so that the table fits a phone
          csvOnly: true,
          label: t('settings.audit.col.request'),
          cell: (e) => esc(e.request_id ?? ''),
        },
      ],
      rows: entries,
      key: (e) => String(e.id),
      empty: emptyState({
        compact: true,
        level: 3,
        title: t('settings.audit.emptyTitle'),
        body: t('settings.audit.emptyBody'),
      }),
      status: `<p class="small soft m-0">${esc(t('settings.audit.status', { count: entries.length, shown: fmt(entries.length) }))}</p>`,
      after: (e) => (auditOpen.has(String(e.id)) ? auditRow(e) : ''),
      pageSize: 25,
      csv: 'audit-log.csv',
    };
    box.innerHTML = dataTable(o);
    bindTable(box, o);
    // On the box: the table draws its rows again as it is sorted and paged.
    rowClicks(box, '[data-table]', 'tr[data-key^="row-"]');
    box.addEventListener(
      'click',
      (ev) => {
        const id = (ev.target as Element).closest<HTMLElement>('[data-audit-entry]')?.dataset.auditEntry;
        if (!id) return;
        if (!auditOpen.delete(id)) auditOpen.add(id);
        morph(box, dataTable(o));
      },
      { signal: bound() },
    );
  } catch {
    if (drawn.aborted) return;
    box.innerHTML = loadFailed(t('settings.audit.failed'), 3, true);
  }
}

function copilotUsageCard(): string {
  return `<div class="card stack gap-3 span-all" id="copilot-usage">
      <h2>${esc(t('settings.usage.title'))}</h2>
      <p class="small soft">${esc(t('settings.usage.lead'))}</p>
      <div data-copilot-usage aria-live="polite">${skeleton.text(3, t('settings.usage.loading'))}</div>
    </div>`;
}

function usageHtml(u: CopilotUsage): string {
  const total = usageTotals(u);
  const b = budgetToday(u);
  const l = u.limits;
  const limit = (n: number, what: 'orgPerMinute' | 'userPerMinute' | 'orgDaily' | 'perQuestion') =>
    n ? t(`settings.usage.limit.${what}`, { n: fmt(n) }) : t(`settings.usage.noLimit.${what}`);
  const budget =
    b.limit === null
      ? esc(t('settings.usage.budgetNoLimit', { used: tokens(b.used) }))
      : esc(
          t('settings.usage.budget', {
            used: tokens(b.used),
            limit: tokens(b.limit),
            share: percent(b.share),
            site: tokens(u.today.site_billed_tokens),
          }),
        );
  const days = u.days.length
    ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('settings.usage.col.day'))}</th><th>${esc(t('settings.usage.col.questions'))}</th><th>${esc(t('settings.usage.col.answered'))}</th><th>${esc(t('settings.usage.col.failed'))}</th><th>${esc(t('settings.usage.col.overBudget'))}</th><th>${esc(t('settings.usage.col.ungrounded'))}</th><th>${esc(t('settings.usage.col.tokens'))}</th><th>${esc(t('settings.usage.col.fromCache'))}</th><th>${esc(t('settings.usage.col.firstText'))}</th><th>${esc(t('settings.usage.col.wholeAnswer'))}</th></tr></thead><tbody>${u.days
        .map(
          (d) =>
            `<tr><td>${esc(d.day)}</td><td>${fmt(d.questions)}</td><td>${fmt(d.answered)}</td><td>${fmt(d.failed)}</td><td>${fmt(d.over_budget)}</td><td>${fmt(d.ungrounded)}</td><td>${esc(tokens(d.billed_tokens))}</td><td>${esc(percent(cacheShare(d)))}</td><td>${esc(duration(d.first_text_p50_ms))} · ${esc(duration(d.first_text_p95_ms))}</td><td>${esc(duration(d.total_p50_ms))} · ${esc(duration(d.total_p95_ms))}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : emptyState({
        compact: true,
        level: 3,
        title: t('settings.usage.emptyTitle'),
        bodyHtml: tHtml('settings.usage.emptyBody', {
          link: `<a href="#/chat">${esc(t('settings.usage.copilot'))}</a>`,
        }),
      });
  const users = u.users.length
    ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('settings.usage.col.who'))}</th><th>${esc(t('settings.usage.col.questions'))}</th><th>${esc(t('settings.usage.col.tokens'))}</th></tr></thead><tbody>${u.users
        .map(
          (p) =>
            `<tr><td>${esc(p.user)} <span class="soft small">${esc(p.email)}</span></td><td>${fmt(p.questions)}</td><td>${esc(tokens(p.billed_tokens))}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '';
  return `<p data-copilot-budget>${budget}</p>
    <div class="row gap-6 wrap" data-copilot-totals>
      <div><div class="small soft">${esc(t('settings.usage.col.questions'))}</div><strong>${fmt(total.questions)}</strong></div>
      <div><div class="small soft">${esc(t('settings.usage.col.answered'))}</div><strong>${fmt(total.answered)}</strong></div>
      <div><div class="small soft">${esc(t('settings.usage.col.failed'))}</div><strong>${fmt(total.failed)}</strong></div>
      <div><div class="small soft">${esc(t('settings.usage.col.overBudget'))}</div><strong>${fmt(total.overBudget)}</strong></div>
      <div><div class="small soft">${esc(t('settings.usage.col.tokens'))}</div><strong>${esc(tokens(total.billed))}</strong></div>
      <div><div class="small soft">${esc(t('settings.usage.col.fromCache'))}</div><strong>${esc(percent(total.cacheShare))}</strong></div>
    </div>
    ${days}${users}
    <p class="small soft">${esc(
      t('settings.usage.limits', {
        orgPerMinute: limit(l.org_questions_per_minute, 'orgPerMinute'),
        userPerMinute: limit(l.user_questions_per_minute, 'userPerMinute'),
        orgDaily: limit(l.org_daily_tokens, 'orgDaily'),
        perQuestion: limit(l.question_tokens, 'perQuestion'),
      }),
    )}</p>`;
}

async function fillCopilotUsage(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector('[data-copilot-usage]');
  const site = ctx.ontology.site;
  if (!box || !site || !ctx.api) return;
  try {
    box.innerHTML = usageHtml(await ctx.api.copilot.usage(site.id, 30));
  } catch {
    box.innerHTML = loadFailed(t('settings.usage.title'), 3, true);
  }
}

// The copilot on this site (threat model G-A4): admins turn it on, knowing what it sends.
function copilotPolicyCard(): string {
  return `<div class="card stack gap-3" id="copilot-policy">
      <h2>${esc(t('settings.policy.title'))}</h2>
      <p class="small soft">${esc(t('settings.policy.lead'))}</p>
      <label class="row gap-2"><input type="checkbox" name="copilot-enabled" data-copilot-enabled disabled /> ${esc(t('settings.policy.toggle'))}</label>
      <p class="small soft" data-copilot-policy aria-live="polite">${esc(t('settings.loading'))}</p>
    </div>`;
}

async function bindCopilotPolicy(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector<HTMLInputElement>('[data-copilot-enabled]');
  const note = root.querySelector('[data-copilot-policy]');
  const site = ctx.ontology.site;
  if (!box || !note || !site || !ctx.api) return;
  const api = ctx.api;
  const show = (s: { configured: boolean; enabled: boolean }) => {
    box.checked = s.enabled;
    box.disabled = false;
    note.textContent = `${t(s.enabled ? 'settings.policy.on' : 'settings.policy.off')}${s.configured ? '' : ` ${t('settings.policy.notSetUp')}`}`;
  };
  const drawn = bound();
  try {
    const s = await api.copilot.status(site.id);
    if (drawn.aborted) return; // drawn again meanwhile: that drawing listens on the box
    show(s);
  } catch {
    if (drawn.aborted) return;
    note.textContent = t('settings.policy.failed');
    return;
  }
  box.addEventListener(
    'change',
    async () => {
      const wanted = box.checked;
      box.disabled = true;
      try {
        show(await api.copilot.setEnabled(site.id, wanted));
        ctx.toast(t(wanted ? 'settings.policy.turnedOn' : 'settings.policy.turnedOff'));
      } catch {
        box.checked = !wanted;
        box.disabled = false;
      }
    },
    { signal: bound() },
  );
}

function notificationsCard(ctx: Context): string {
  const role = ctx.ontology.role;
  const canChoose = role === 'engineer' || role === 'admin';
  const mine = canChoose
    ? `<form class="stack gap-2" id="notify-prefs" aria-live="polite">
        <p class="small soft" data-notify-email>${esc(t('settings.loading'))}</p>
        <label class="row gap-2"><input type="checkbox" name="on_assigned" disabled /> ${esc(t('settings.notify.onAssigned'))}</label>
        <label class="row gap-2"><input type="checkbox" name="on_raised" disabled /> ${esc(t('settings.notify.onRaised'))}</label>
        <div><button class="btn primary" type="submit" disabled>${esc(t('settings.save'))}</button></div>
      </form>`
    : `<p class="small soft">${esc(t('settings.notify.readOnly'))}</p>`;
  const teams =
    role === 'admin'
      ? `<form class="stack gap-2" id="teams-form">
        <h3>${esc(t('settings.teams.title'))}</h3>
        <p class="small soft" data-teams-status>${esc(t('settings.loading'))}</p>
        <label class="field">${esc(t('settings.teams.urlLabel'))}<input type="url" name="url" data-api="webhook_url" placeholder="${esc(TEAMS_EXAMPLE)}" autocomplete="off" /></label>
        <label class="row gap-2"><input type="checkbox" name="on_raised" checked /> ${esc(t('settings.teams.onRaised'))}</label>
        <div class="row gap-2"><button class="btn primary" type="submit">${esc(t('settings.save'))}</button><button class="btn" type="button" data-teams-remove>${esc(t('settings.teams.remove'))}</button></div>
      </form>
      <h3>${esc(t('settings.teams.recent'))}</h3>
      <div data-deliveries aria-live="polite">${skeleton.table(3, 4, t('settings.teams.loading'))}</div>`
      : '';
  return `<div class="card stack gap-3 span-all" id="notifications">
      <h2>${esc(t('settings.notify.title'))}</h2>
      <p class="small soft">${esc(t('settings.notify.lead'))}</p>
      ${mine}
      ${teams}
    </div>`;
}

export function deliveryState(d: Pick<Delivery, 'sent_at' | 'failed_at' | 'attempts' | 'last_error'>): string {
  if (d.sent_at) return `<span class="badge good">${esc(t('settings.delivery.sent'))}</span>`;
  if (d.failed_at)
    return `<span class="badge bad" title="${esc(d.last_error ?? '')}">${esc(t('settings.delivery.gaveUp'))}</span>`;
  if (d.attempts)
    return `<span class="badge warn" title="${esc(d.last_error ?? '')}">${esc(t('settings.delivery.retrying'))}</span>`;
  return `<span class="badge">${esc(t('settings.delivery.waiting'))}</span>`;
}

// Choices made but not yet saved, kept across re-renders (the page re-renders as the API answers),
// for whoever made them, on the site and API they were made on; dropped on leaving the page.
interface NotifyDraft {
  key: string;
  on_raised?: boolean;
  on_assigned?: boolean;
  url?: string;
  teams_on_raised?: boolean;
}
let notifyDraft: NotifyDraft = { key: '' };
// Leaving the page drops what was typed and not saved (the router reads routes in any case).
onNavigate((hash) => {
  if (routeOf(hash) === 'settings') return;
  notifyDraft = { key: '' };
  sourceDraft = null;
});

async function fillNotifications(root: HTMLElement, ctx: Context): Promise<void> {
  const site = ctx.ontology.site;
  const api = ctx.api;
  if (!site || !api || !root.querySelector('#notifications')) return;
  const key = `${api.baseUrl}|${site.id}|${viewer(ctx)}`;
  if (notifyDraft.key !== key) notifyDraft = { key };
  const draft = notifyDraft;
  const prefsForm = root.querySelector<HTMLFormElement>('#notify-prefs');
  if (prefsForm) {
    const box = (name: string) => need<HTMLInputElement>(prefsForm, `[name=${name}]`);
    const show = (p: NotificationPrefs) => {
      need(prefsForm, '[data-notify-email]').textContent = t('settings.notify.emailsGoTo', { email: p.email });
      box('on_raised').checked = draft.on_raised ?? p.on_raised;
      box('on_assigned').checked = draft.on_assigned ?? p.on_assigned;
      for (const el of prefsForm.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button'))
        el.disabled = false;
    };
    for (const name of ['on_raised', 'on_assigned'] as const)
      box(name).addEventListener('change', () => (draft[name] = box(name).checked), { signal: bound() });
    api.notifications.preferences(site.id).then(show, () => {
      need(prefsForm, '[data-notify-email]').textContent = t('settings.notify.failed');
    });
    onSubmit(root, '#notify-prefs', () => {
      const prefs = { on_raised: box('on_raised').checked, on_assigned: box('on_assigned').checked };
      return api.notifications.setPreferences(site.id, prefs).then(
        (p) => {
          delete draft.on_raised;
          delete draft.on_assigned;
          show(p);
          ctx.toast(t('settings.notify.saved'));
        },
        () => undefined, // the client showed why
      );
    });
  }
  const teamsForm = root.querySelector<HTMLFormElement>('#teams-form');
  if (!teamsForm) return;
  const status = need(teamsForm, '[data-teams-status]');
  let configured = false;
  const showTeams = (ch: TeamsChannel) => {
    configured = ch.configured;
    status.textContent = ch.configured
      ? t(ch.on_raised ? 'settings.teams.connectedAll' : 'settings.teams.connectedNone', { host: ch.host ?? '' })
      : t('settings.teams.none');
    need<HTMLInputElement>(teamsForm, '[name=on_raised]').checked = draft.teams_on_raised ?? ch.on_raised;
  };
  const urlBox = need<HTMLInputElement>(teamsForm, '[name=url]');
  const onRaisedBox = need<HTMLInputElement>(teamsForm, '[name=on_raised]');
  urlBox.value = draft.url ?? '';
  if (draft.teams_on_raised !== undefined) onRaisedBox.checked = draft.teams_on_raised;
  urlBox.addEventListener('input', () => (draft.url = urlBox.value), { signal: bound() });
  onRaisedBox.addEventListener('change', () => (draft.teams_on_raised = onRaisedBox.checked), { signal: bound() });
  api.notifications.teams(site.id).then(showTeams, () => (status.textContent = t('settings.teams.failed')));
  const save = (url: string | null | undefined) =>
    api.notifications.setTeams(site.id, url, need<HTMLInputElement>(teamsForm, '[name=on_raised]').checked).then(
      (ch) => {
        delete draft.url;
        delete draft.teams_on_raised;
        teamsForm.reset();
        showTeams(ch);
        ctx.toast(
          t(
            url === undefined
              ? 'settings.teams.updated'
              : ch.configured
                ? 'settings.teams.saved'
                : 'settings.teams.removed',
          ),
        );
      },
      () => undefined, // the client showed why
    );
  onSubmit(root, '#teams-form', (form) => {
    const url = field(form, 'url').trim();
    if (!url && !configured) {
      ctx.toast(t('settings.teams.pasteUrl'));
      return;
    }
    return save(url || undefined); // no URL: keep the channel, change only what it hears of
  });
  onAll(root, '[data-teams-remove]', 'click', async () => {
    const yes = await confirmDialog({
      title: t('settings.teams.confirmTitle'),
      body: t('settings.teams.confirmBody'),
      confirm: t('settings.teams.confirm'),
      tone: 'danger',
    });
    if (yes) void save(null);
  });
  const list = root.querySelector('[data-deliveries]');
  if (!list) return;
  try {
    const rows = await api.notifications.deliveries(site.id, { limit: 20 });
    list.innerHTML = rows.length
      ? table({
          headers: [
            t('settings.delivery.col.when'),
            t('settings.delivery.col.what'),
            t('settings.delivery.col.to'),
            t('settings.delivery.col.state'),
            t('settings.delivery.col.why'),
          ],
          rowsHtml: rows
            .map(
              (d) =>
                `<tr><td>${esc(dateTime(d.created_at))}</td><td>${esc(t(d.kind === 'warning_raised' ? 'settings.delivery.raised' : 'settings.delivery.assigned'))} · <span class="mono">${escTag(d.signal_tag)}</span></td><td>${escTag(d.recipient)}</td><td>${deliveryState(d)}</td><td class="small">${esc(d.sent_at ? '' : (d.last_error ?? ''))}</td></tr>`,
            )
            .join(''),
          stacks: true,
        })
      : emptyState({
          compact: true,
          level: 4,
          title: t('settings.delivery.emptyTitle'),
          body: t('settings.delivery.emptyBody'),
        });
  } catch {
    list.innerHTML = loadFailed(t('settings.delivery.failed'), 4);
  }
}

// A just-registered agent's token, shown until dismissed: Tiles never shows it again.
// It belongs to the API, site and admin it was created for, and is dropped as
// soon as any of them changes (another API or site, another user, signing out).
interface Revealed {
  name: string;
  token: string;
  apiUrl: string;
  siteId: string;
  user: string;
}
let revealed: Revealed | null = null;

// The latest "Test connection" result, kept so a re-render (say the ontology finishing loading)
// shows it again rather than wiping it.
let apiCheck = '';
let apiCheckSeq = 0;
// The data source as typed and not yet saved, and the saved one it was typed against: a re-render
// must not wipe an address being typed or a choice being made, but a source saved some other way
// (signing in, a ?api= link) replaces it.
let sourceDraft: { base: string; mode: 'local' | 'api'; apiUrl: string } | null = null;
const sourceKey = (ds: { mode: string; apiUrl: string }): string => `${ds.mode}|${ds.apiUrl}`;

// What Reset workspace does to the preferences (#425): kept with the account (the API, a site
// open), they stay; otherwise they go back to the defaults.
const prefsKept = (ctx: Context): 'account' | 'browser' => ctx.preferences.kept;

function readSource(form: HTMLFormElement): { mode: 'local' | 'api'; apiUrl: string } {
  const mode = (form.elements.namedItem('mode') as RadioNodeList).value === 'api' ? 'api' : 'local';
  return { mode, apiUrl: field(form, 'apiUrl') };
}

// Who is looking: whether they are signed in, and as whom.
function viewer(ctx: Context): string {
  return `${ctx.auth.signedIn ? 'signed-in' : 'dev'}:${ctx.state.user.email}`;
}

export function tokenStillShown(
  r: Revealed | null,
  apiUrl: string | undefined,
  siteId: string | undefined,
  admin: boolean,
  user: string,
): r is Revealed {
  return !!r && admin && r.apiUrl === apiUrl && r.siteId === siteId && r.user === user;
}

function agentsCard(admin: boolean): string {
  return `<div class="card stack gap-3 span-all" id="agents">
      <h2>${esc(t('settings.agents.title'))}</h2>
      <p class="small soft">${esc(t('settings.agents.lead'))}${admin ? ` ${tHtml('settings.agents.install', { help: `<a href="${esc(helpHref('edge-agents'))}">${esc(t('settings.agents.installHelp'))}</a>` })}` : ''}</p>
      <div data-agent-token aria-live="polite"></div>
      <div data-agent-rows aria-live="polite">${skeleton.table(2, 5, t('settings.agents.loading'))}</div>
      ${
        admin
          ? `<form class="row gap-2 wrap" id="agent-form">
          <label class="field grow min-w-field">${esc(t('settings.agents.nameLabel'))}<input type="text" name="name" placeholder="${esc(t('settings.agents.namePlaceholder'))}" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,62}" title="${esc(t('settings.agents.nameRule'))}" required /></label>
          <div class="self-end"><button class="btn primary" type="submit">${esc(t('settings.agents.register'))}</button></div>
        </form>`
          : ''
      }
    </div>`;
}

// Each connector's name and status; the detail (e.g. why it is down) is in the tooltip.
export function connectorList(a: EdgeAgent): string {
  if (!a.connectors.length) return '—';
  const tone = { ok: 'good', degraded: 'warn', down: 'bad' } as const;
  return a.connectors
    .map(
      (c) =>
        `<span class="badge ${tone[c.status]}" title="${esc(`${c.kind}: ${c.detail}`)}">${esc(c.name)} ${esc(c.status)}</span>`,
    )
    .join(' ');
}

// Readings waiting on the agent's disk for Tiles; the counters and any problem are in the tooltip.
export function bufferSummary(a: Pick<EdgeAgent, 'buffer'>): string {
  const b = a.buffer;
  if (!b) return '—';
  const tone = b.dropped > 0 ? 'bad' : b.problem ? 'warn' : 'good';
  const waiting = b.oldest_at
    ? t('settings.buffer.waitingSince', { queued: b.queued, when: dateTime(b.oldest_at) })
    : t('settings.buffer.waiting', { queued: b.queued });
  const counts = t('settings.buffer.counts', { sent: b.sent, dropped: b.dropped, rejected: b.rejected });
  const title = `${waiting}. ${counts}.${b.problem ? ` ${b.problem}` : ''}`;
  return `<span class="badge ${tone}" title="${esc(title)}">${esc(t('settings.buffer.queued', { queued: fmt(b.queued) }))}</span>`;
}

function agentStatus(a: EdgeAgent): string {
  const tone = a.status === 'online' ? 'good' : a.status === 'offline' ? 'bad' : '';
  return `<span class="badge ${tone}">${esc(a.status)}</span>`;
}

function showToken(root: HTMLElement, ctx: Context): void {
  const box = root.querySelector('[data-agent-token]');
  if (!box) return;
  const admin = ctx.ontology.role === 'admin';
  if (!tokenStillShown(revealed, ctx.api?.baseUrl, ctx.ontology.site?.id, admin, viewer(ctx))) revealed = null;
  if (!revealed) {
    box.innerHTML = '';
    return;
  }
  const config = `[tiles]\nurl = "${revealed.apiUrl}"\ntoken_file = "token"\n\n[agent]\nheartbeat_seconds = 30`;
  box.innerHTML = `<div class="stack gap-2">
      <p>${tHtml('settings.token.lead', { title: `<b>${esc(t('settings.token.for', { name: revealed.name }))}</b>`, file: `<code>${esc(TOKEN_FILE)}</code>` })}</p>
      <pre class="code-block" data-token>${esc(revealed.token)}</pre>
      <p class="small soft">${tHtml('settings.token.config', { file: `<code>${esc(CONFIG_FILE)}</code>` })}</p>
      <pre class="code-block">${esc(config)}</pre>
      <div><button class="btn" type="button" data-token-done>${esc(t('settings.token.done'))}</button></div>
    </div>`;
  onAll(box, '[data-token-done]', 'click', () => {
    revealed = null;
    showToken(root, ctx);
  });
}

async function fillAgents(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector('[data-agent-rows]');
  const site = ctx.ontology.site;
  const api = ctx.api;
  if (!box || !site || !api) return;
  const admin = ctx.ontology.role === 'admin';
  let agents: EdgeAgent[];
  try {
    agents = await api.agents.list(site.id);
  } catch {
    box.innerHTML = loadFailed(t('settings.agents.failed'));
    return;
  }
  // The agents as a table (U5.02): sorted, their columns chosen.
  const o: TableOptions<EdgeAgent> = {
    id: 'agents',
    label: t('settings.agents.title'),
    columns: [
      { key: 'name', label: t('settings.agents.col.name'), value: (a) => a.name, cell: (a) => esc(a.name) },
      { key: 'status', label: t('settings.agents.col.status'), value: (a) => a.status, cell: (a) => agentStatus(a) },
      {
        key: 'seen',
        label: t('settings.agents.col.seen'),
        value: (a) => a.last_seen_at,
        cell: (a) => (a.last_seen_at ? esc(dateTime(a.last_seen_at)) : '—'),
      },
      {
        key: 'host',
        label: t('settings.agents.col.host'),
        value: (a) => a.hostname,
        cell: (a) => esc(a.hostname ?? '—'),
      },
      {
        key: 'version',
        label: t('settings.agents.col.version'),
        value: (a) => a.version,
        cell: (a) => esc(a.version ?? '—'),
      },
      { key: 'connectors', label: t('settings.agents.col.connectors'), cell: (a) => connectorList(a) },
      {
        key: 'buffer',
        label: t('settings.agents.col.buffer'),
        value: (a) => a.buffer?.queued ?? null,
        cell: (a) => bufferSummary(a),
      },
      ...(admin
        ? [
            {
              key: 'actions',
              label: t('settings.agents.col.actions'),
              srOnly: true,
              fixed: true,
              cell: (a: EdgeAgent) =>
                `<button class="btn sm danger" type="button" data-revoke-agent="${esc(a.id)}" data-agent-name="${esc(a.name)}">${esc(t('settings.agents.revoke'))}</button>`,
            },
          ]
        : []),
    ],
    rows: agents,
    key: (a) => a.id,
    empty: emptyState({
      compact: true,
      level: 3,
      title: t('settings.agents.emptyTitle'),
      body: admin ? t('settings.agents.emptyAdmin') : t('settings.agents.emptyOther'),
    }),
  };
  box.innerHTML = dataTable(o);
  bindTable(box, o);
  onAll(box, '[data-revoke-agent]', 'click', async (el) => {
    const name = el.dataset.agentName ?? '';
    const yes = await confirmDialog({
      title: t('settings.agents.confirmTitle', { name }),
      body: t('settings.agents.confirmBody'),
      confirm: t('settings.agents.revoke'),
      tone: 'danger',
    });
    if (!yes) return;
    api.agents.revoke(site.id, el.dataset.revokeAgent ?? '').then(
      () => {
        ctx.toast(t('settings.agents.revoked', { name }));
        return fillAgents(root, ctx);
      },
      () => undefined, // the client already showed why
    );
  });
}

function bindAgents(root: HTMLElement, ctx: Context): void {
  const site = ctx.ontology.site;
  const api = ctx.api;
  if (!site || !api || !root.querySelector('#agents')) return;
  showToken(root, ctx);
  void fillAgents(root, ctx);
  onSubmit(root, '#agent-form', (form) => {
    const name = field(form, 'name').trim();
    return api.agents.register(site.id, name).then(
      ({ token }) => {
        revealed = { name, token, apiUrl: api.baseUrl, siteId: site.id, user: viewer(ctx) };
        form.reset();
        showToken(root, ctx);
        return fillAgents(root, ctx);
      },
      () => undefined, // the client already showed why
    );
  });
}

const view: View = {
  id: 'settings',
  get title() {
    return t('settings.title');
  },
  icon: 'settings',
  render(ctx) {
    const { user } = ctx.state;
    const ds = ctx.dataSource;
    // The form shows what is being typed; the page follows what is saved.
    const typed = sourceDraft?.base === sourceKey(ds) ? sourceDraft : ds;
    // Cards drawn from the first frame come first; those shown only once the API says who you are
    // (an organisation admin, the site and your role on it) come last, so arriving they move nothing
    // above them (U2.04).
    return `
      ${pageHead({ eyebrow: t('settings.eyebrow'), title: t('settings.title') })}
      <div class="grid g2">
        <form class="card stack gap-3" id="profile">
          <h2>${esc(t('settings.profile.title'))}</h2>
          <p class="small soft">${esc(t('settings.profile.lead'))}</p>
          <label class="field">${esc(t('settings.profile.name'))}<input type="text" name="name" value="${esc(user.name)}" required /></label>
          <label class="field">${esc(t('settings.profile.email'))}<input type="text" name="email" value="${esc(user.email)}" required /></label>
          <div><button class="btn primary" type="submit">${esc(t('settings.save'))}</button></div>
        </form>
        <div class="card stack gap-3" id="your-preferences">
          <h2>${esc(t('settings.prefs.title'))}</h2>
          <p class="small soft">${esc(t('settings.prefs.lead'))}</p>
          <div>${linkButton(t('settings.prefs.open'), '#/preferences', { icon: 'sliders-horizontal' })}</div>
        </div>
        <div class="card stack gap-3">
          <h2>${esc(t(ds.mode === 'api' ? 'settings.demo.titleApi' : 'settings.demo.title'))}</h2>
          <p class="small soft">${esc(t(ds.mode === 'api' ? 'settings.demo.leadApi' : 'settings.demo.lead', { prefs: prefsKept(ctx) }))}</p>
          <div><button class="btn danger" data-reset>${esc(t('settings.demo.reset'))}</button></div>
        </div>
        <form class="card stack gap-3" id="datasource">
          <h2>${esc(t('settings.source.title'))}</h2>
          <p class="small soft">${esc(t('settings.source.lead'))}</p>
          <label class="row gap-2"><input type="radio" name="mode" value="local" ${typed.mode === 'local' ? 'checked' : ''} /> ${esc(t('settings.source.local'))}</label>
          <label class="row gap-2"><input type="radio" name="mode" value="api" ${typed.mode === 'api' ? 'checked' : ''} /> ${esc(t('settings.source.api'))}</label>
          <label class="field">${esc(t('settings.source.address'))}<input type="url" name="apiUrl" value="${esc(typed.apiUrl)}" placeholder="${esc(API_EXAMPLE)}" /></label>
          <div class="row gap-2"><button class="btn primary" type="submit">${esc(t('settings.save'))}</button><button class="btn" type="button" data-test-api>${esc(t('settings.source.test'))}</button></div>
          <p class="small soft" data-api-status aria-live="polite">${esc(apiCheck)}</p>
        </form>
        ${ds.mode === 'api' ? accountCard(ctx) : ''}
        <div class="card stack gap-3" id="about">
          <h2>${esc(t('settings.about.title'))}</h2>
          <p class="small soft">${esc(t('settings.about.lead'))}</p>
          <div>${linkButton(t('settings.about.styleguide'), '#/styleguide', { icon: 'palette' })}</div>
        </div>
        ${ds.mode === 'api' ? orgSignInCard(ctx) : ''}
        ${ds.mode === 'api' ? uxCard(ctx) : ''}
        ${ctx.ontology.site ? notificationsCard(ctx) : ''}
        ${ctx.ontology.site ? agentsCard(ctx.ontology.role === 'admin') : ''}
        ${ctx.ontology.role === 'admin' && ctx.ontology.site ? copilotPolicyCard() : ''}
        ${ctx.ontology.role === 'admin' ? copilotUsageCard() : ''}
        ${ctx.api && ctx.ontology.role === 'admin' && ctx.ontology.site ? feedbackCard() : ''}
        ${ctx.ontology.role === 'admin' ? auditCard() : ''}
      </div>`;
  },
  bind(root, ctx) {
    onSubmit(root, '#profile', (form) => {
      const name = field(form, 'name').trim();
      const email = field(form, 'email').trim();
      ctx.update((s) => (s.user = { name, email }));
      ctx.toast(t('settings.profile.saved'));
    });
    onSubmit(root, '#datasource', (form) => {
      const { mode, apiUrl: typedUrl } = readSource(form);
      const typedApi = normalizeBaseUrl(typedUrl);
      // Only API mode needs an address; local mode keeps the last good one.
      if (mode === 'api' && !isHttpUrl(typedApi)) {
        ctx.toast(t('settings.source.needAddress', { example: API_EXAMPLE }));
        return;
      }
      apiCheck = '';
      sourceDraft = null;
      const was = ctx.dataSource;
      const apiUrl = isHttpUrl(typedApi) ? typedApi : was.apiUrl;
      // The same API keeps the site that is open (#627); another opens its own first one.
      const siteId = apiUrl === was.apiUrl ? (ctx.ontology.site?.id ?? was.siteId) : undefined;
      ctx.setDataSource({ mode, apiUrl, siteId });
      ctx.toast(t(mode === 'api' ? 'settings.source.usingApi' : 'settings.source.usingLocal'));
    });
    const source = need<HTMLFormElement>(root, '#datasource');
    source.addEventListener(
      'input',
      () => {
        sourceDraft = { base: sourceKey(ctx.dataSource), ...readSource(source) };
      },
      { signal: bound() },
    );
    onAll(root, '[data-test-api]', 'click', async () => {
      const url = field(need<HTMLFormElement>(root, '#datasource'), 'apiUrl');
      const seq = ++apiCheckSeq;
      // The page may have been re-rendered meanwhile: write to the status line shown now.
      const show = (text: string) => {
        if (seq !== apiCheckSeq) return; // a later check answers instead
        apiCheck = text;
        const status = document.querySelector('#view [data-api-status]');
        if (status) status.textContent = text;
      };
      show(t('settings.source.checking'));
      try {
        const h = await createApiClient({ baseUrl: url, onError: (e) => ctx.toast(e.message) }).health();
        show(
          isTilesHealth(h)
            ? t('settings.source.connected', { version: h.version, env: h.env })
            : t('settings.source.notTiles'),
        );
      } catch {
        show(t('settings.source.unreachable'));
      }
    });
    if (ctx.ontology.role === 'admin') {
      void bindCopilotPolicy(root, ctx);
      void fillCopilotUsage(root, ctx);
      void fillAudit(root, ctx);
      void bindFeedback(root, ctx);
    }
    bindAgents(root, ctx);
    void fillNotifications(root, ctx);
    onAll(root, '[data-sign-in]', 'click', () => void ctx.auth.signIn());
    onSubmit(root, '#org-sign-in-form', (form) => ctx.auth.signIn(field(form, 'org')));
    onAll(root, '[data-sign-out]', 'click', () => void ctx.auth.signOut());
    bindOrgSignIn(root, ctx);
    void bindUx(root, ctx);
    onAll(root, '[data-reset]', 'click', async () => {
      // What it says about preferences is what it does: asked again if that changed meanwhile (a
      // site opening while the dialog was up).
      for (;;) {
        const asked = prefsKept(ctx);
        const yes = await confirmDialog({
          title: t('settings.demo.confirmTitle'),
          body: t(ctx.dataSource.mode === 'api' ? 'settings.demo.confirmBodyApi' : 'settings.demo.confirmBody', {
            prefs: asked,
          }),
          confirm: t('settings.demo.reset'),
          tone: 'danger',
          typeToConfirm: 'reset',
        });
        if (!yes) return;
        if (prefsKept(ctx) === asked) return ctx.reset({ keepPrefs: asked === 'account' });
      }
    });
  },
};

export default view;
