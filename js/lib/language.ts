// The language Tiles is shown in (U6.03): English, German, and a pseudo-locale for testing layouts.
// Chosen with ?lang=<code> (for every visit whose address has it; kept without the API), in Your
// preferences (U6.06), or by the browser's languages; English otherwise.
// A language's messages are a classic script, js/messages-<code>.js (scripts/messages.js), added to
// the page when it is chosen, so they work from file:// and stay out of the bundle. The
// pseudo-locale is made here from English: accented and 40% longer, in brackets, so text that was
// never put in the catalogue, cut off or overflowing shows at once (the visual tests run in it).

import { addCatalogue, currentLocale, setLocale } from './i18n.ts';
import { load, save } from './store.ts';

// Each named in its own language.
export const LANGUAGES: readonly { code: string; name: string }[] = [
  { code: 'en', name: 'English' }, // i18n-ok
  { code: 'de', name: 'Deutsch' }, // i18n-ok
];
export const PSEUDO = 'en-XA';
const KEY = 'language';
const known = (code: string | null | undefined): code is string =>
  Boolean(code) && (code === PSEUDO || LANGUAGES.some((l) => l.code === code));

// The language the address asks for (?lang=), if Tiles has it.
export function askedLanguage(search: string = typeof location === 'undefined' ? '' : location.search): string | null {
  const asked = new URLSearchParams(search).get('lang');
  return known(asked) ? asked : null;
}

// The one asked for, the one chosen before, else the browser's first we have.
export function chosenLanguage(
  asked: string | null = null,
  browser: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages,
): string {
  if (asked) return asked;
  const kept = load<string | null>(KEY, null);
  if (known(kept)) return kept;
  return browserLanguage(browser);
}

// Takes `lang` out of the address; true when it was there.
function withoutAsked(): boolean {
  const url = new URL(location.href);
  if (!url.searchParams.has('lang')) return false;
  url.searchParams.delete('lang');
  try {
    history.replaceState(history.state, '', url);
  } catch {
    // a browser that refuses keeps the address it had
  }
  return true;
}

// Another language was chosen on the page: `lang` leaves the address, so a reload doesn't ask for it
// again, and leaves this visit's earlier entries as Back returns to them. A browser may tell of no
// hash change between two addresses whose query differs too: the page is told, so it is drawn.
export function forgetAsked(): void {
  withoutAsked();
  window.addEventListener('popstate', () => {
    if (!withoutAsked()) return;
    let told = false;
    const note = (): void => void (told = true);
    window.addEventListener('hashchange', note, { once: true });
    setTimeout(() => {
      window.removeEventListener('hashchange', note);
      if (!told) window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
  });
}

// Signing in or out leaves for the provider's page and comes back without the address's query, put
// back only once the answer is read: the language asked for is carried over that in the tab.
const CARRIED = 'tiles:asked-language';
export function carryAsked(code: string | null): void {
  try {
    if (code) sessionStorage.setItem(CARRIED, code);
    else sessionStorage.removeItem(CARRIED);
  } catch {
    // no storage: the page is in the language kept until the next load
  }
}
export function takeCarried(): string | null {
  try {
    const code = sessionStorage.getItem(CARRIED);
    sessionStorage.removeItem(CARRIED);
    return known(code) ? code : null;
  } catch {
    return null;
  }
}

// The browser's first language Tiles has; English without one.
export function browserLanguage(
  browser: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages,
): string {
  for (const tag of browser) {
    const base = tag.split('-')[0]?.toLowerCase();
    if (known(base) && base !== PSEUDO) return base;
  }
  return 'en';
}

export const keepLanguage = (code: string): void => save(KEY, code);
// The language chosen before, if any (U6.06: null, the browser's); never the pseudo-locale.
export const keptLanguage = (): string | null => {
  const kept = load<string | null>(KEY, null);
  return known(kept) && kept !== PSEUDO ? kept : null;
};
// Back to the browser's language (U6.06: Preferences' "Your browser's").
export const forgetLanguage = (): void => save(KEY, null);

type Messages = Record<string, Record<string, string> | undefined>;
const messages = (): Messages => (globalThis as { TILES_MESSAGES?: Messages }).TILES_MESSAGES ?? {};

// Where the bundle came from, so a catalogue loads beside it (also from file://).
function scriptBase(): string {
  const bundle = document.querySelector<HTMLScriptElement>('script[src*="tiles.bundle.js"]');
  return bundle ? bundle.src.replace(/tiles\.bundle\.js.*$/, '') : 'js/';
}

const loading = new Map<string, Promise<void>>();
function loadScript(code: string): Promise<void> {
  let p = loading.get(code);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `${scriptBase()}messages-${code}.js`;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`messages-${code}.js`));
      document.head.append(s);
    });
    loading.set(code, p);
    p.catch(() => loading.delete(code)); // tried again next time
  }
  return p;
}

let pseudoMade = false;
let latest = 0;

// Shows the page in a language: its messages loaded (once) and set; English if they can't be. Only
// the latest asked is set: a slow catalogue arriving after another choice changes nothing (null).
export async function useLanguage(code: string): Promise<string | null> {
  const mine = ++latest;
  if (code === PSEUDO) {
    if (!pseudoMade) addCatalogue(PSEUDO, pseudoCatalogue(messages().en ?? {}));
    pseudoMade = true;
  } else if (code !== 'en' && !messages()[code]) {
    try {
      await loadScript(code);
    } catch {
      code = 'en';
    }
  }
  if (mine !== latest) return null;
  setLocale(code);
  if (typeof document !== 'undefined') document.documentElement.lang = code === PSEUDO ? 'en' : currentLocale();
  return currentLocale();
}

// ---- the pseudo-locale --------------------------------------------------------------------------

const ACCENTED: Readonly<Record<string, string>> = Object.fromEntries(
  [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c, i) => [
    c,
    [...'àƀçđéƒĝĥîĵķĺɱñöþǫŕšţûṽŵẋýžÀßÇÐÉƑĜĤÎĴĶĹṀÑÖÞǪŔŠŢÛṼŴẊÝŽ'][i] ?? c, // i18n-ok
  ]),
);

const closing = (text: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
};

// A message's words accented, its ICU structure ({values}, plural and select keys, #) as it was.
function accent(message: string): string {
  let out = '';
  let i = 0;
  while (i < message.length) {
    const open = message.indexOf('{', i);
    const words = message.slice(i, open < 0 ? undefined : open);
    out += [...words].map((c) => ACCENTED[c] ?? c).join('');
    if (open < 0) break;
    const end = closing(message, open);
    if (end < 0) return out + message.slice(open);
    const inner = message.slice(open + 1, end);
    const [name, kind, ...rest] = inner.split(',');
    if (kind === undefined) out += `{${inner}}`;
    else {
      // The options: `key {body}` pairs, each body accented in turn.
      const body = rest.join(',');
      let opts = '';
      let k = 0;
      while (k < body.length) {
        const o = body.indexOf('{', k);
        if (o < 0) break;
        const e = closing(body, o);
        if (e < 0) break;
        opts += `${body.slice(k, o)}{${accent(body.slice(o + 1, e))}}`;
        k = e + 1;
      }
      out += `{${name},${kind},${opts}}`;
    }
    i = end + 1;
  }
  return out;
}

// How many characters a person sees: values left out, a plural or select as its longest option.
function visible(message: string): number {
  let n = 0;
  let i = 0;
  while (i < message.length) {
    const open = message.indexOf('{', i);
    n += (open < 0 ? message.slice(i) : message.slice(i, open)).length;
    if (open < 0) break;
    const end = closing(message, open);
    if (end < 0) break;
    const [, kind, ...rest] = message.slice(open + 1, end).split(',');
    if (kind !== undefined) {
      const body = rest.join(',');
      let longest = 0;
      for (let k = 0; k < body.length;) {
        const o = body.indexOf('{', k);
        if (o < 0) break;
        const e = closing(body, o);
        if (e < 0) break;
        longest = Math.max(longest, visible(body.slice(o + 1, e)));
        k = e + 1;
      }
      n += longest;
    }
    i = end + 1;
  }
  return n;
}

// Accented, 40% longer and in brackets: "[Śàṽé ·····]".
export function pseudo(message: string): string {
  const text = accent(message);
  const length = visible(message);
  return `[${text}${length ? ` ${'·'.repeat(Math.max(1, Math.round(length * 0.4)))}` : ''}]`;
}

export const pseudoCatalogue = (english: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(english).map(([k, v]) => [k, pseudo(v)]));
