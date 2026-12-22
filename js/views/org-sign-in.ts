// Settings: the organisation's own sign-in (T5.05), for organisation admins. Its identity provider
// (a customer's Entra ID tenant, say) and the SCIM tokens its provisioning client uses. Shown in
// API mode; the card hides itself for anyone who isn't an organisation admin.

import { bound, esc, field, need, onSubmit } from '../lib/dom.ts';
import { afterRender } from '../lib/forms.ts';
import { morph } from '../lib/morph.ts';
import type { IdentityProvider, ScimToken } from '../lib/api.ts';
import { groupRolesText, providerFromForm, scimBaseUrl } from '../lib/org-sign-in.ts';
import type { Context } from './types.ts';
import { loadFailed, skeleton } from '../lib/ui.ts';
import { confirmDialog } from '../lib/overlay.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { dateTime } from '../lib/format.ts';

// A SCIM token just made: shown until dismissed, to the admin who made it, for that API only.
const GUIDE = '<code>docs/guides/entra-id.md</code>'; // i18n-ok
const ISS = '<code>iss</code>'; // i18n-ok
const AUD = '<code>aud</code>'; // i18n-ok
const SCOPES = 'openid profile email offline_access api://'; // i18n-ok
// A placeholder in an example: <tenant ID>.
const angled = (words: string): string => `&lt;${esc(words)}&gt;`; // i18n-ok

let revealed: { name: string; token: string; apiUrl: string; user: string } | null = null;

// The organisation's cards (this one, UX analytics) shown to this person on this API: drawn again,
// one stays shown with what it holds while the API is asked once more, rather than hiding and
// jumping back (U2.04).
export const shownTo = new Set<string>();
export const viewer = (ctx: Context, card = 'org'): string => `${card}|${ctx.api?.baseUrl}|${ctx.state.user.email}`;

// Its parts are filled once drawn (bindOrgSignIn), a skeleton at first: drawn into the page's HTML, a
// skeleton is never the same twice (it counts down to showing), so each redraw emptied the form (#606).
export function orgSignInCard(ctx: Context): string {
  return `<div class="card stack gap-3 span-all" id="org-sign-in"${shownTo.has(viewer(ctx)) ? '' : ' hidden'}>
      <h2>${esc(t('orgSignIn.title'))}</h2>
      <p class="small soft">${tHtml('orgSignIn.lead', { guide: GUIDE })}</p>
      <div data-org-provider aria-live="polite" data-morph="if-changed"></div>
      <h3>${esc(t('orgSignIn.scim.title'))}</h3>
      <div data-scim aria-live="polite" data-morph="if-changed"></div>
    </div>`;
}

function providerForm(p: IdentityProvider | null, viaProvider: boolean): string {
  const v = (s: string | null | undefined) => esc(s ?? '');
  const updated = p ? ` ${esc(t('orgSignIn.updated', { time: dateTime(p.updated_at) }))}` : '';
  const status = !p
    ? `<p class="small soft">${esc(t('orgSignIn.deploymentProvider'))}</p>`
    : p.verified
      ? `<p class="small">${tHtml('orgSignIn.signsIn', { issuer: `<b>${esc(p.issuer)}</b>`, enforced: p.enforced ? 'yes' : 'no' })}${updated}</p>`
      : `<p class="small" data-org-provider-pending><span class="badge warn">${esc(t('orgSignIn.notConfirmed'))}</span> ${tHtml('orgSignIn.confirm', { issuer: `<b>${esc(p.issuer)}</b>`, account: `<i>${esc(t('orgSignIn.account'))}</i>` })}${updated}</p>`;
  const enforceHint = viaProvider ? t('orgSignIn.enforce') : t('orgSignIn.enforceFirst');
  return `${status}
    <form class="stack gap-2 no-print" id="org-provider-form">
      <label class="field">${tHtml('orgSignIn.form.issuer', { iss: ISS, example: `https://login.microsoftonline.com/${angled(t('orgSignIn.form.tenantId'))}/v2.0` })}<input type="url" name="issuer" value="${v(p?.issuer)}" required autocomplete="off" /></label>
      <div class="grid g2 gap-2">
        <label class="field">${esc(t('orgSignIn.form.clientId'))}<input type="text" name="clientId" value="${v(p?.client_id)}" required autocomplete="off" /></label>
        <label class="field">${tHtml('orgSignIn.form.audience', { aud: AUD })}<input type="text" name="audience" value="${v(p?.audience)}" required autocomplete="off" /></label>
      </div>
      <label class="field">${tHtml('orgSignIn.form.scope', { example: `${SCOPES}${angled(t('orgSignIn.form.apiAppId'))}/access` })}<input type="text" name="scope" value="${v(p?.scope ?? 'openid email profile')}" autocomplete="off" /></label>
      <label class="field">${esc(t('orgSignIn.form.jwks'))}<input type="url" name="jwksUrl" value="${v(p?.jwks_url)}" autocomplete="off" /></label>
      <label class="field">${tHtml('orgSignIn.form.groups', { example: `<code>${angled(t('orgSignIn.form.groupId'))} = engineer</code>` })}<textarea name="groupRoles" rows="3" spellcheck="false">${esc(groupRolesText(p?.group_roles ?? {}))}</textarea></label>
      <label class="row gap-2"><input type="checkbox" name="enforced" ${p?.enforced ? 'checked' : ''} /> ${esc(enforceHint)}</label>
      <div class="row gap-2"><button class="btn primary" type="submit">${esc(t('orgSignIn.form.save'))}</button>${p ? `<button class="btn danger" type="button" data-org-provider-remove>${esc(t('orgSignIn.remove'))}</button>` : ''}</div>
    </form>`;
}

function scimHtml(ctx: Context, tokens: ScimToken[]): string {
  const api = ctx.api;
  if (!api) return '';
  const shown =
    revealed && revealed.apiUrl === api.baseUrl && revealed.user === ctx.state.user.email
      ? `<div class="stack gap-2" data-scim-token>
          <p>${tHtml('orgSignIn.scim.revealed', { name: `<b>${esc(t('orgSignIn.scim.tokenFor', { name: revealed.name }))}</b>` })}</p>
          <pre class="code-block">${esc(revealed.token)}</pre>
          <div><button class="btn" type="button" data-scim-token-done>${esc(t('orgSignIn.scim.done'))}</button></div>
        </div>`
      : '';
  const active = tokens.filter((tok) => !tok.revoked_at);
  const rows = active.length
    ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('orgSignIn.scim.head.token'))}</th><th>${esc(t('orgSignIn.scim.head.made'))}</th><th>${esc(t('orgSignIn.scim.head.lastUsed'))}</th><th><span class="sr-only">${esc(t('orgSignIn.scim.head.actions'))}</span></th></tr></thead><tbody>${active
        .map(
          (tok) =>
            `<tr><td>${esc(tok.name)}</td><td>${esc(dateTime(tok.created_at))}</td><td>${tok.last_used_at ? esc(dateTime(tok.last_used_at)) : esc(t('orgSignIn.scim.never'))}</td><td><button class="btn sm danger" type="button" data-revoke-scim="${esc(tok.id)}" data-scim-name="${esc(tok.name)}">${esc(t('orgSignIn.scim.revoke'))}</button></td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : `<p class="small soft">${esc(t('orgSignIn.scim.none'))}</p>`;
  return `<p class="small">${tHtml('orgSignIn.scim.tenant', { url: `<code>${esc(scimBaseUrl(api.baseUrl))}</code>` })}</p>
    ${shown}${rows}
    <form class="row gap-2 wrap no-print" id="scim-token-form">
      <label class="field grow min-w-field">${esc(t('orgSignIn.scim.newFor'))}<input type="text" name="name" data-label="${esc(t('orgSignIn.scim.tokenName'))}" placeholder="${esc(t('orgSignIn.scim.placeholder'))}" maxlength="120" required /></label>
      <div class="self-end"><button class="btn primary" type="submit">${esc(t('orgSignIn.scim.make'))}</button></div>
    </form>`;
}

// The person and API the card's parts were filled for: for another, they start afresh.
let filledFor = '';

// Fills a part in place: what is being typed in its form stays, and the API's errors on it (#606).
function fill(box: Element, html: string): void {
  morph(box, html);
  afterRender();
}

// A part that couldn't be read says so; its form, with what is being typed, stays below.
function failed(box: Element, html: string): void {
  for (const el of [...box.children]) if (!el.matches('form')) el.remove();
  box.insertAdjacentHTML('afterbegin', html);
}

async function fillScim(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector('[data-scim]');
  const api = ctx.api;
  if (!box || !api) return;
  const who = viewer(ctx);
  let tokens: ScimToken[];
  try {
    tokens = await api.org.scimTokens();
  } catch {
    if (filledFor === who) failed(box, loadFailed(t('orgSignIn.scim.loadName'), 4));
    return;
  }
  if (filledFor !== who) return;
  fill(box, scimHtml(ctx, tokens));
  wireForms(root, ctx);
}

async function fillProvider(root: HTMLElement, ctx: Context): Promise<void> {
  const card = root.querySelector<HTMLElement>('#org-sign-in');
  const box = root.querySelector('[data-org-provider]');
  const api = ctx.api;
  if (!card || !box || !api) return;
  const who = viewer(ctx);
  let provider: IdentityProvider | null;
  try {
    // Only organisation admins see the card: shown as soon as that is known, its form to follow.
    if (!(await api.org.me()).admin) return card.remove();
    shownTo.add(who);
    card.hidden = false;
    provider = await api.org.identityProvider();
  } catch {
    if (filledFor !== who) return;
    shownTo.add(who);
    card.hidden = false;
    failed(box, `<p class="small soft">${esc(t('orgSignIn.loadFailed'))}</p>`);
    return;
  }
  if (filledFor !== who) return;
  const viaProvider = !!provider && ctx.auth.signedIn && ctx.auth.signInOrg !== '';
  fill(box, providerForm(provider, viaProvider));
  wireForms(root, ctx);
  await fillScim(root, ctx);
}

function wireForms(root: HTMLElement, ctx: Context): void {
  const api = ctx.api;
  if (!api) return;
  onSubmit(root, '#scim-token-form', (form) => {
    const name = field(form, 'name').trim();
    return api.org.createScimToken(name).then(
      ({ token }) => {
        revealed = { name, token, apiUrl: api.baseUrl, user: ctx.state.user.email };
        return fillScim(root, ctx);
      },
      () => undefined,
    );
  });
  onSubmit(root, '#org-provider-form', (form) => {
    const { provider: body, errors } = providerFromForm({
      issuer: field(form, 'issuer'),
      clientId: field(form, 'clientId'),
      audience: field(form, 'audience'),
      scope: field(form, 'scope'),
      jwksUrl: field(form, 'jwksUrl'),
      groupRoles: field(form, 'groupRoles'),
      enforced: (form.elements.namedItem('enforced') as HTMLInputElement).checked,
    });
    if (!body) return ctx.toast(errors.join('. '));
    return api.org.setIdentityProvider(body).then(
      () => {
        ctx.toast(t('orgSignIn.saved'));
        return fillProvider(root, ctx);
      },
      () => undefined,
    );
  });
}

// The page drawn again keeps the card's parts as they are (`data-morph`), so they are wired at once,
// not only when the API has answered again (#617).
export function bindOrgSignIn(root: HTMLElement, ctx: Context): void {
  const card = root.querySelector<HTMLElement>('#org-sign-in');
  const api = ctx.api;
  if (!card || !api) return;
  const box = need(card, '[data-org-provider]');
  if (filledFor !== viewer(ctx) || !box.firstChild) {
    box.innerHTML = skeleton.text(2);
    need(card, '[data-scim]').innerHTML = '';
    filledFor = viewer(ctx);
  }
  wireForms(root, ctx);
  card.addEventListener(
    'click',
    (e) => {
      const button = e.target instanceof Element ? e.target.closest<HTMLElement>('button') : null;
      if (button?.matches('[data-scim-token-done]')) {
        revealed = null;
        void fillScim(root, ctx);
      } else if (button?.matches('[data-revoke-scim]')) void revoke(button);
      else if (button?.matches('[data-org-provider-remove]')) void remove();
    },
    { signal: bound() },
  );
  const revoke = async (el: HTMLElement): Promise<void> => {
    const { scimName: name = '', revokeScim: id = '' } = el.dataset;
    const yes = await confirmDialog({
      title: t('orgSignIn.scim.revokeTitle', { name }),
      body: t('orgSignIn.scim.revokeBody'),
      confirm: t('orgSignIn.scim.revoke'),
      tone: 'danger',
    });
    if (!yes) return;
    api.org.revokeScimToken(id).then(
      () => {
        ctx.toast(t('orgSignIn.scim.revoked', { name }));
        return fillScim(root, ctx);
      },
      () => undefined, // the client already showed why
    );
  };
  const remove = async (): Promise<void> => {
    const yes = await confirmDialog({
      title: t('orgSignIn.removeTitle'),
      body: t('orgSignIn.removeBody'),
      confirm: t('orgSignIn.remove'),
      tone: 'danger',
    });
    if (!yes) return;
    api.org.removeIdentityProvider().then(
      () => {
        ctx.toast(t('orgSignIn.removed'));
        return fillProvider(root, ctx);
      },
      () => undefined,
    );
  };
  void fillProvider(root, ctx);
}
