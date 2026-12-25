import { ux } from '../lib/analytics.ts';
import { ask, suggestions } from '../lib/copilot.ts';
import {
  copilotOff,
  copilotOffKey,
  answerHtml,
  applyEvent,
  emptyAnswer,
  evidenceLink,
  exchanges,
  groundingWarning,
  toolLabel,
  type Answer,
  type Exchange,
} from '../lib/copilot-chat.ts';
import { isGone, type CopilotConversation } from '../lib/api.ts';
import {
  esc,
  need,
  onAction,
  onAll,
  onSubmit,
  field,
  onNavigate,
  onPageItself,
  routeOf,
  scrollBehavior,
  bound,
} from '../lib/dom.ts';
import type { Context, View } from './types.ts';
import { isRemoving, removeLater } from '../lib/undo.ts';
import { apiUnreachable, emptyState, errorState, loadingState, button, pageHead, skeleton } from '../lib/ui.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { dateTime } from '../lib/format.ts';

// The copilot page. With the Tiles API and its copilot on (T4.01–T4.04): your conversations, each
// answer streamed in with the tools it used (expandable, each citation linked to its result and
// to where the evidence lives), a warning when an answer states what no tool returned, and a
// thumbs up or down with a comment. Otherwise the built-in skills answer on the demo data.

interface Ui {
  conversation: string | null;
}
const uiState = (ctx: Context) => ctx.ui<Ui>('chat', { conversation: null });

const API_SUGGESTIONS = (): string[] => [
  t('chat.suggest.open'),
  t('chat.suggest.health'),
  t('chat.suggest.sensors'),
  t('chat.suggest.wear'),
];

let remote: {
  site: string;
  configured: boolean | null;
  enabled: boolean;
  failed?: boolean; // the status couldn't be read (offline, an error): not the same as "not set up"
  conversations: CopilotConversation[] | null;
  read: number; // which reading this is, counted as they start (0: none answered yet)
} | null = null;
let reads = 0; // readings started so far
let thread: { key: string; exchanges: Exchange[]; failed?: boolean } | null = null;
let live: { key: string; question: string; answer: Answer } | null = null;
let busy = false;
let draft = ''; // the question being typed, kept across re-renders
// A question to ask, put in the box from elsewhere (the command palette, U4.02): sent with Enter.
export function prefill(text: string): void {
  draft = text;
  focusComposer = true;
}
// Asked before it is known who answers (undecided), or whether the conversation a link names is there
// (sought): it waits in the box, and is asked once that is (#617).
// It is for the site chosen and the conversation open (or none) then: gone to another, it isn't sent.
let asked: { text: string; site: string | undefined; conversation: string | null } | null = null;
function waitWith(ctx: Context, text: string): void {
  asked = { text, site: ctx.dataSource.siteId, conversation: uiState(ctx).conversation };
  ctx.rerender();
}
let focusComposer = false; // once drawn, the box takes the focus (so Enter sends what was put in it)
let rating: { key: string; comment: string } | null = null; // a thumbs-down comment being written
// An answer that failed (the error isn't stored), shown after the conversation reloads.
let failure: { key: string; question: string; error: string } | null = null;
// The conversation open in the tab's last load (U3.05) is opened again only once the list says it is
// still there: one deleted meanwhile (here or elsewhere) is let go rather than asked for. So is one a
// link names. Only a reading started after that may say it is gone, as it may have been made since the
// one before, in another tab: this is how many had started by then (null: nothing left to look up).
let sought: number | null = 0;

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;
const threadKey = (ctx: Context): string => `${siteId(ctx)}|${uiState(ctx).conversation}`;

onNavigate((hash) => {
  if (routeOf(hash) !== 'chat') {
    keepAsked(); // not asked behind your back: it is in the box when you come back
    remote = null;
    thread = null;
  }
});

// A question that waits goes back to being typed.
function keepAsked(): void {
  if (asked === null) return;
  draft = asked.text;
  asked = null;
}

// The page itself asked for with a conversation open (the breadcrumb above it): a new one.
let closeOpen = false;
onPageItself('chat', (itself) => (closeOpen = itself));

async function loadRemote(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  // Checking again on the same site keeps what is shown meanwhile: a re-render (a click) must not
  // drop the page to the built-in skills until the answer comes.
  if (remote?.site !== site) remote = { site, configured: null, enabled: false, conversations: null, read: 0 };
  const read = ++reads;
  // Answers can come in another order than asked: an earlier reading never replaces a later one.
  const latest = () => remote?.site === site && read > remote.read;
  try {
    const { configured, enabled } = await ctx.api.copilot.status(site);
    const conversations = configured && enabled ? await ctx.api.copilot.conversations(site) : [];
    if (latest()) remote = { site, configured, enabled, conversations, read };
  } catch {
    if (latest()) remote = { site, configured: false, enabled: false, failed: true, conversations: [], read };
  }
  ctx.rerender();
}

// The conversation being read: once, however often the page is drawn meanwhile. Only the latest read's
// answer counts: one from before it may be out of date.
let asking: { key: string } | null = null;
async function loadThread(ctx: Context, id: string): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const key = `${site}|${id}`;
  if (asking?.key === key) return;
  const mine = (asking = { key });
  const counts = () => asking === mine && threadKey(ctx) === key;
  try {
    const got = await ctx.api.copilot.get(site, id);
    if (counts()) thread = { key, exchanges: exchanges(got.history) };
  } catch (e) {
    if (counts()) {
      if (isGone(e)) uiState(ctx).conversation = null;
      thread = isGone(e) ? null : { key, exchanges: [], failed: true };
    }
  } finally {
    if (asking === mine) asking = null;
  }
  ctx.rerender();
}

// `cited`: every tool result of the conversation so far, which an answer may cite.
function answerBody(a: Answer, cited: Answer['tools'], conversation: string | null): string {
  const tools = a.tools.length
    ? `<details class="trace" data-trace><summary>${esc(t('chat.usedTools', { count: a.tools.length }))}</summary><ol class="stack gap-1_5 mt-1_5 m-0 pl-5">${a.tools
        .map((tool) => {
          const link = evidenceLink(tool);
          const state = tool.isError === null ? '…' : tool.isError ? '✗' : '✓';
          return `<li ${tool.n !== null ? `id="cite-${tool.n}"` : ''} data-tool="${esc(tool.name)}"><b>${tool.n !== null ? `[${tool.n}]` : ''}</b> <code>${esc(toolLabel(tool))}</code> <span class="${tool.isError ? 'bad' : 'soft'}">${state}</span>${
            tool.preview ? `<pre class="small soft pre-wrap mt-1 m-0">${esc(tool.preview)}</pre>` : ''
          }${link ? ` <a href="${esc(link.href)}">${esc(link.text)} →</a>` : ''}</li>`;
        })
        .join('')}</ol></details>`
    : '';
  const withdrawn = a.retracted
    .map((r) => `<p class="small soft" data-retracted>${esc(t('chat.withdrawn', { reason: r.reason }))}</p>`)
    .join('');
  const warning = groundingWarning(a.grounding);
  const vote = (r: 'up' | 'down', label: string) =>
    `<button class="btn sm ${a.feedback?.rating === r ? 'primary' : ''}" type="button" data-rate="${r}" data-seq="${a.seq}" aria-pressed="${a.feedback?.rating === r}" title="${esc(t(r === 'up' ? 'chat.helpful' : 'chat.notHelpful'))}">${label}</button>`;
  const rateKey = `${conversation}|${a.seq}`;
  const feedback =
    a.done && a.seq !== null && conversation
      ? `<div class="row gap-1_5 mt-2 items-center" data-feedback>${vote('up', '👍')}${vote('down', '👎')}${
          a.feedback?.comment
            ? `<span class="small soft">${esc(t('ui.quoted', { text: a.feedback.comment }))}</span>`
            : ''
        }</div>${
          rating?.key === rateKey
            ? `<form class="row gap-1_5 mt-1_5" data-rate-form="${a.seq}"><input type="text" name="comment" maxlength="2000" placeholder="${esc(t('chat.whatWrong'))}" value="${esc(rating.comment)}" class="grow"><button class="btn sm" type="submit">${esc(t('chat.send'))}</button></form>`
            : ''
        }`
      : '';
  return `${withdrawn}${tools}<div data-answer-text>${answerHtml(a.text, cited)}${a.done ? '' : '<span class="soft"> …</span>'}</div>${
    warning ? `<p class="small text-warn" role="note" data-grounding-warning>⚠ ${esc(warning)}</p>` : ''
  }${a.error ? `<p class="small text-bad" role="alert">${esc(a.error)}</p>` : ''}${feedback}`;
}

function remoteRender(ctx: Context): string {
  const ui = uiState(ctx);
  const api = ctx.api?.baseUrl ?? '';
  const site = siteId(ctx) ?? '';
  // Deleted with an Undo toast still showing (U2.03): kept out of the list.
  const list = remote?.conversations?.filter((c) => !isRemoving({ kind: 'conversation', api, site, id: c.id }));
  const items =
    list === null || list === undefined
      ? skeleton.list()
      : list
          .map(
            (c) =>
              `<button class="review-row ${ui.conversation === c.id ? 'sel' : ''}" data-conversation="${esc(c.id)}" data-key="conversation-${esc(c.id)}"><b>${esc(c.title || t('chat.newConversation'))}</b><span class="small muted">${esc(dateTime(c.updated_at, { zone: false }))}</span></button>`,
          )
          .join('') ||
        emptyState({ compact: true, title: t('chat.noConversations'), body: t('chat.noConversationsBody') });
  const key = threadKey(ctx);
  const shown = ui.conversation && thread?.key === key ? thread.exchanges : [];
  const last = shown.at(-1);
  if (failure?.key === key && last && last.question === failure.question && !last.answer?.text) {
    last.answer = { ...(last.answer ?? emptyAnswer()), error: failure.error, done: true };
  }
  const cited: Answer['tools'] = [];
  const log = [
    ...shown.map((e) => {
      cited.push(...(e.answer?.tools ?? []));
      const body = e.answer
        ? answerBody(e.answer, [...cited], ui.conversation)
        : `<p class="small soft">${esc(t('chat.noAnswer'))}</p>`;
      return `<div class="msg user">${esc(e.question)}</div><div class="msg bot copilot-answer">${body}</div>`;
    }),
    ...(live && live.key === key
      ? [
          `<div class="msg user">${esc(live.question)}</div><div class="msg bot copilot-answer" data-live>${answerBody(live.answer, [...cited, ...live.answer.tools], null)}</div>`,
        ]
      : []),
  ].join('');
  const loading = ui.conversation && thread?.key !== key && !live;
  const waits = busy || asked !== null;
  return `<div class="copilot">
      <div class="card stack gap-2">
        <button class="btn primary" type="button" data-new-conversation>${esc(t('chat.newConversation'))}</button>
        <div class="review-list" data-conversations>${items}</div>
      </div>
      <div class="chat">
        <div class="chat-log" id="chat-log">${
          loading
            ? loadingState()
            : thread?.key === key && thread.failed && !live
              ? errorState({
                  title: t('chat.threadFailed'),
                  body: t('errors.notRead'),
                  retry: 'thread-retry',
                  compact: true,
                })
              : log ||
                emptyState({
                  illustration: 'chat',
                  title: t('chat.emptyTitle'),
                  body: t('chat.emptyApi'),
                })
        }</div>
        <div>
          <div class="chips mt-2_5 mb-2_5 m-0" data-tour="chat-examples">${API_SUGGESTIONS()
            .map((s) => `<button class="chip" type="button" data-q="${esc(s)}">${esc(s)}</button>`)
            .join('')}</div>
          <form class="composer" id="composer" data-tour="chat-ask">
            <input type="text" name="q" value="${esc(asked?.text ?? draft)}" placeholder="${esc(t('chat.placeholderApi'))}" autocomplete="off" aria-label="${esc(t('chat.question'))}" ${waits ? 'disabled' : ''} />
            <button class="btn primary" type="submit" ${waits ? 'disabled' : ''}>${esc(t('chat.ask'))}</button>
            ${ui.conversation ? `<button class="btn" type="button" data-delete-conversation ${waits ? 'disabled' : ''}>${esc(t('chat.delete'))}</button>` : ''}
          </form>
          <p class="small soft mt-1_5">${esc(t('chat.privacy'))}</p>
        </div>
      </div>
    </div>`;
}

// The log follows its latest message while it is scrolled to the end, and when a message arrives.
// Scrolled up to read, a refresh (which keeps the element, U3.03) leaves it there.
const shownCount = new WeakMap<HTMLElement, number>();
const readingUp = new WeakSet<HTMLElement>();
function toEnd(log: HTMLElement): void {
  log.addEventListener(
    'scroll',
    () => {
      if (log.scrollTop + log.clientHeight >= log.scrollHeight - 8) readingUp.delete(log);
      else readingUp.add(log);
    },
    { signal: bound(), passive: true },
  );
  if (shownCount.get(log) === log.childElementCount && readingUp.has(log)) return;
  shownCount.set(log, log.childElementCount);
  log.scrollTop = log.scrollHeight;
}

function drawLive(): void {
  const el = document.querySelector<HTMLElement>('[data-live]');
  if (!el || !live) return;
  const before = thread?.key === live.key ? thread.exchanges.flatMap((e) => e.answer?.tools ?? []) : [];
  el.innerHTML = answerBody(live.answer, [...before, ...live.answer.tools], null);
  const log = document.querySelector<HTMLElement>('#chat-log');
  if (log) log.scrollTop = log.scrollHeight;
}

async function send(ctx: Context, question: string): Promise<void> {
  const site = siteId(ctx);
  const api = ctx.api;
  const text = question.trim();
  if (!api || !site || !text || busy || asked !== null) return;
  if (sought !== null) {
    waitWith(ctx, question); // for the conversation a link names, once it is known to be there (askWaiting)
    return;
  }
  ux('task', 'copilot.asked');
  busy = true;
  draft = '';
  failure = null;
  const ui = uiState(ctx);
  let sent = false; // the question reached the API (it is stored, so it isn't asked again)
  try {
    if (!ui.conversation) {
      const created = await api.copilot.create(site);
      if (ctx.api !== api) {
        draft = text; // another site opened meanwhile (#610): it isn't asked there, but back in the box
        return;
      }
      ui.conversation = created.id;
      thread = { key: threadKey(ctx), exchanges: [] };
    }
    const id = ui.conversation;
    live = { key: threadKey(ctx), question: text, answer: emptyAnswer() };
    ctx.rerender();
    await api.copilot.ask(site, id, text, (e) => {
      sent = true;
      if (!live) return;
      live.answer = applyEvent(live.answer, e.event, (e.data ?? {}) as Record<string, unknown>);
      drawLive();
    });
  } catch (e) {
    // The client showed why. Not sent: the question can be asked again; cut off: say so.
    if (!sent) draft = text;
    else if (live) live.answer = { ...live.answer, error: e instanceof Error ? e.message : t('chat.cutOff') };
  } finally {
    busy = false;
    if (live?.answer.error) failure = { key: live.key, question: text, error: live.answer.error };
    live = null;
    asking = null; // one begun before the answer lacks it
    if (ui.conversation) await loadThread(ctx, ui.conversation);
    void loadRemote(ctx);
  }
}

// A rating is shown at once (U2.08) and taken back if the API refuses it. One request at a time per
// answer: another click meanwhile is dropped, but a comment waits for the rating before it.
const ratingSent = new Map<string, Promise<void>>();
async function rate(ctx: Context, seq: number, value: 'up' | 'down', comment: string): Promise<void> {
  const site = siteId(ctx);
  const id = uiState(ctx).conversation;
  if (!ctx.api || !site || !id) return;
  const key = `${id}|${seq}`;
  const pending = ratingSent.get(key);
  if (pending && !comment) return;
  if (pending) await pending;
  const work = rateNow(ctx, site, id, seq, value, comment);
  ratingSent.set(key, work);
  try {
    await work;
  } finally {
    if (ratingSent.get(key) === work) ratingSent.delete(key);
  }
}

async function rateNow(
  ctx: Context,
  site: string,
  id: string,
  seq: number,
  value: 'up' | 'down',
  comment: string,
): Promise<void> {
  if (!ctx.api) return;
  const answer = thread?.exchanges.find((e) => e.answer?.seq === seq)?.answer;
  const current = answer?.feedback ?? null;
  const clear = current?.rating === value && !comment;
  const prompt = rating;
  if (answer) answer.feedback = clear ? null : { rating: value, comment };
  rating = value === 'down' && !comment && current?.rating !== 'down' ? { key: `${id}|${seq}`, comment: '' } : null;
  ctx.rerender();
  try {
    const saved = clear ? null : await ctx.api.copilot.rate(site, id, seq, value, comment);
    if (clear) await ctx.api.copilot.unrate(site, id, seq);
    if (answer) answer.feedback = saved; // as stored; no need to fetch the conversation again
    if (comment) ctx.toast(t('chat.thanks'));
  } catch {
    // The client showed why; the rating goes back to what it was.
    if (answer) answer.feedback = current;
    rating = prompt;
  }
  ctx.rerender();
}

function remoteBind(root: HTMLElement, ctx: Context): void {
  const ui = uiState(ctx);
  const site = siteId(ctx);
  if (!ui.conversation) sought = null;
  if (sought !== null && remote?.site === site && remote.conversations) {
    if (remote.conversations.some((c) => c.id === ui.conversation)) sought = null;
    else if (remote.read > sought) {
      sought = null;
      ui.conversation = null;
      if (asked) asked.conversation = null; // let go by the page, not by the person: asked in a new one
      ctx.toast(t('chat.linkGone'), { type: 'info', duration: 8000 });
      ctx.rerender();
      return;
    } else if (reads === sought) void loadRemote(ctx); // else one started since is on its way
  }
  if (sought === null && ui.conversation && thread?.key !== threadKey(ctx) && !live)
    void loadThread(ctx, ui.conversation);
  const logEl = root.querySelector<HTMLElement>('#chat-log');
  if (logEl) toEnd(logEl);
  onSubmit(root, '#composer', (form) => send(ctx, field(form, 'q')));
  onAll(root, '[data-q]', 'click', (b) => void send(ctx, b.dataset.q ?? ''));
  onAll(root, '[data-thread-retry]', 'click', () => {
    thread = null;
    ctx.rerender();
  });
  onAll(root, '[data-new-conversation]', 'click', () => {
    ui.conversation = null;
    thread = null;
    ctx.rerender();
    root.querySelector<HTMLInputElement>('#composer [name=q]')?.focus();
  });
  onAll(root, '[data-conversation]', 'click', (el) => {
    ui.conversation = el.dataset.conversation ?? null;
    rating = null;
    ctx.rerender();
  });
  // Deleted at once, with Undo (U2.03): sent when the toast goes, so Undo needs nothing back.
  onAll(root, '[data-delete-conversation]', 'click', () => {
    const id = ui.conversation;
    const api = ctx.api;
    if (!api || !site || !id) return;
    removeLater({
      toast: ctx.toast,
      message: t('chat.deleted'),
      removal: { kind: 'conversation', api: api.baseUrl, site, id },
      hide: () => {
        if (ui.conversation === id) {
          ui.conversation = null;
          thread = null;
        }
        ctx.rerender();
      },
      restore: () => {
        // Opened again only where it was, and if nothing else was opened meanwhile.
        if (siteId(ctx) === site && !ui.conversation) ui.conversation = id;
        ctx.rerender();
      },
      send: () => api.copilot.remove(site, id),
      sent: () => loadRemote(ctx),
    });
  });
  onAll(root, '[data-cite]', 'click', (el, e) => {
    e.preventDefault();
    const target = [...document.querySelectorAll<HTMLElement>(`[id="cite-${el.dataset.cite ?? ''}"]`)].at(-1);
    const details = target?.closest('details');
    if (details) details.open = true;
    target?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
    target?.classList.add('flash');
    setTimeout(() => target?.classList.remove('flash'), 1200);
  });
  onAction(root, '[data-rate]', (el) =>
    rate(ctx, Number(el.dataset.seq), el.dataset.rate === 'up' ? 'up' : 'down', ''),
  );
  root.querySelectorAll<HTMLFormElement>('[data-rate-form]').forEach((form) => {
    form.querySelector<HTMLInputElement>('[name=comment]')?.addEventListener(
      'input',
      (e) => {
        if (rating) rating.comment = (e.target as HTMLInputElement).value;
      },
      { signal: bound() },
    );
    form.addEventListener(
      'submit',
      (e) => {
        e.preventDefault();
        const comment = field(form, 'comment').trim();
        if (!comment) return void ctx.toast(t('chat.sayWhatWrong'));
        void rate(ctx, Number(form.dataset.rateForm), 'down', comment);
      },
      { signal: bound() },
    );
  });
}

// ---- the built-in skills on the demo data (no API, or its copilot is off) ----------------

function localRender(ctx: Context, note = ''): string {
  const log = ctx.state.chat;
  const waits = asked !== null;
  const messages = log.length
    ? log
        .map((m) =>
          m.role === 'user'
            ? `<div class="msg user">${esc(m.text)}</div>`
            : `<div class="msg bot">${m.steps?.length ? `<div class="trace">${m.steps.map((s) => `<div>${esc(s)}</div>`).join('')}</div>` : ''}${esc(m.text)}${m.link ? `\n<a href="${esc(m.link)}">${esc(t('chat.openEvidence'))}</a>` : ''}</div>`,
        )
        .join('')
    : emptyState({
        illustration: 'chat',
        title: t('chat.emptyTitle'),
        body: t('chat.emptyLocal'),
      });
  return `${ctx.api ? `<div class="chat-note">${note}</div>` : ''}
      <div class="chat">
        <div class="chat-log" id="chat-log">${messages}</div>
        <div>
          ${ctx.api ? `<p class="small soft mt-2_5" id="chat-demo-label" data-demo-questions>${esc(t('chat.demoQuestions'))}</p>` : ''}
          <div class="chips mt-2_5 mb-2_5 m-0" data-tour="chat-examples"${ctx.api ? ' role="group" aria-labelledby="chat-demo-label"' : ''}>${suggestions()
            .map((s) => `<button class="chip" data-q="${esc(s)}"${waits ? ' disabled' : ''}>${esc(s)}</button>`)
            .join('')}</div>
          <form class="composer" id="composer" data-tour="chat-ask">
            <input type="text" name="q" value="${esc(asked?.text ?? draft)}" placeholder="${esc(t('chat.placeholderLocal'))}" autocomplete="off" aria-label="${esc(t('chat.question'))}"${waits ? ' readonly' : ''} />
            ${button(t('chat.ask'), { variant: 'primary', type: 'submit', busy: waits })}
          </form>
        </div>
      </div>`;
}

// After the page is drawn (and its heading has taken the focus), the box takes it, when a question
// was put in it from elsewhere.
function takeFocus(root: HTMLElement): void {
  if (!focusComposer) return;
  focusComposer = false;
  requestAnimationFrame(() => root.querySelector<HTMLInputElement>('#composer [name=q]')?.focus());
}

function sendLocal(ctx: Context, q: string): void {
  if (!q.trim()) return;
  const answer = ask(q, {
    graph: ctx.graph,
    batches: ctx.state.batches,
    weld: ctx.state.weld,
    shots: ctx.state.shots,
  });
  if (!answer) return;
  draft = ''; // asked: a question the palette put in the box (prefill) is done with
  ctx.update((s) => {
    s.chat.push({ role: 'user', text: q.trim() });
    s.chat.push({ role: 'bot', text: answer.text, steps: answer.steps, link: answer.link, skill: answer.skill });
  });
  document.querySelector<HTMLInputElement>('#composer input')?.focus();
}

function localBind(root: HTMLElement, ctx: Context): void {
  const logEl = need(root, '#chat-log');
  toEnd(logEl);
  const send = (q: string): void => {
    if (!undecided(ctx)) return sendLocal(ctx, q);
    if (!q.trim() || asked !== null) return;
    waitWith(ctx, q);
  };
  onSubmit(root, '#composer', (form) => send(field(form, 'q')));
  onAll(root, '[data-q]', 'click', (b) => send(b.dataset.q ?? ''));
  onAll(root, '[data-clear]', 'click', () => ctx.update((s) => (s.chat = [])));
}

const remoteOn = (ctx: Context): boolean =>
  Boolean(
    ctx.api && ctx.ontology.status === 'ready' && remote?.site === siteId(ctx) && remote?.configured && remote.enabled,
  );

// With the API, whether its copilot answers isn't known until the site has loaded and said so. Without
// it, or when it can't be reached, the built-in skills do.
const undecided = (ctx: Context): boolean => {
  const { status } = ctx.ontology;
  const site = siteId(ctx);
  if (!ctx.api || status === 'error') return false;
  return status === 'loading' || (site !== null && (remote?.site !== site || remote.configured === null));
};

// The question that waited, now that it is known who answers: the site's copilot, or the built-in
// skills where there is none. When that couldn't be found out it stays in the box, to ask again.
function askWaiting(ctx: Context): void {
  if (asked === null || undecided(ctx)) return;
  const on = remoteOn(ctx);
  if (on && (busy || sought !== null)) return; // an answer on its way, or the linked conversation looked up
  const question = asked.text;
  keepAsked();
  if (on) void send(ctx, question);
  else if (ctx.ontology.status === 'error' || remote?.failed) ctx.rerender();
  else sendLocal(ctx, question);
}

const view: View = {
  id: 'chat',
  get title() {
    return t('chat.title');
  },
  icon: 'sparkles',
  // Your conversation open: `#/chat?conversation=<id>`, let go when it isn't (or no longer) yours.
  query: {
    read(params, ctx) {
      const id = params.get('conversation');
      const ui = uiState(ctx);
      if (!id || id === ui.conversation) return;
      ui.conversation = id;
      sought = reads;
      asking = null; // one begun before the link was followed doesn't answer it
    },
    write(ctx) {
      return { conversation: ctx.api ? uiState(ctx).conversation : null };
    },
  },
  leaveSite: (ctx) => void (uiState(ctx).conversation = null),
  crumbs(ctx) {
    const { conversation } = uiState(ctx);
    const c = conversation && remoteOn(ctx) ? remote?.conversations?.find((x) => x.id === conversation) : null;
    return c ? [{ label: c.title || t('chat.newConversation') }] : [];
  },
  render(ctx) {
    if (closeOpen) uiState(ctx).conversation = null;
    closeOpen = false;
    if (asked && (asked.site !== ctx.dataSource.siteId || asked.conversation !== uiState(ctx).conversation))
      keepAsked();
    const on = remoteOn(ctx);
    const head = `
      ${pageHead({
        title: t('chat.title'),
        lead: t('chat.lead'),
        actionsHtml:
          !on && ctx.state.chat.length ? button(t('chat.clear'), { size: 'sm', attrs: { 'data-clear': true } }) : '',
      })}`;
    if (on) return head + remoteRender(ctx);
    // Only what was read for this site: after a switch, the last site's answer isn't shown meanwhile.
    const mine = ctx.api && remote?.site === siteId(ctx) ? remote : null;
    const checking = ctx.api && (!mine || mine.configured === null);
    const off = mine ? copilotOff(mine, ctx.ontology.role) : null;
    const key = off ? copilotOffKey(off) : null;
    const mark =
      off?.why === 'site'
        ? 'data-copilot-site-off'
        : off?.why === 'unchecked'
          ? 'data-copilot-unchecked'
          : 'data-copilot-off';
    // With the API the note's place is kept from the first frame (U2.04): checking, then what it found.
    const note =
      ctx.ontology.status === 'error'
        ? apiUnreachable(ctx.ontology.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })
        : !key
          ? ctx.api
            ? `<p class="small soft mb-2"${checking ? '' : ' hidden'}>${esc(t('chat.checking'))}</p>`
            : ''
          : key === 'serviceOff'
            ? `<p class="small soft mb-2" ${mark}>${esc(t('chat.serviceOff', { key: 'TILES_ANTHROPIC_API_KEY', model: 'TILES_COPILOT_MODEL' }))}</p>`
            : key === 'siteOff'
              ? `<p class="small soft mb-2" ${mark}>${tHtml('chat.siteOff', { settings: `<a href="#/settings">${esc(t('chat.settings'))}</a>` })}</p>`
              : key === 'checkFailed'
                ? `<p class="small mb-2 row gap-2 wrap" role="alert" ${mark}><span>${esc(t('chat.checkFailed'))}</span>${button(t('chat.checkAgain'), { size: 'sm', attrs: { 'data-copilot-retry': true } })}</p>`
                : `<p class="small soft mb-2" ${mark}>${esc(t(key === 'notSetUp' ? 'chat.notSetUp' : 'chat.serviceNotSetUp'))}</p>`;
    return head + localRender(ctx, note);
  },
  bind(root, ctx) {
    const site = siteId(ctx);
    if (ctx.api && ctx.ontology.status === 'ready' && site && remote?.site !== site) void loadRemote(ctx);
    if (remoteOn(ctx)) remoteBind(root, ctx);
    else localBind(root, ctx);
    root.querySelector<HTMLInputElement>('#composer [name=q]')?.addEventListener(
      'input',
      (e) => {
        draft = (e.target as HTMLInputElement).value;
      },
      { signal: bound() },
    );
    onAll(root, '[data-copilot-retry]', 'click', () => {
      remote = null; // check again from the start
      void loadRemote(ctx);
      ctx.rerender();
    });
    takeFocus(root);
    askWaiting(ctx); // last: it draws the page again
  },
};

export default view;
