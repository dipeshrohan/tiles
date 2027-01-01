// Measuring layout shift on load, shared by layout-shift-1 and -2.test.js (every page of a full site, pages.js) and
// layout-shift-sites.test.js (sites with little or nothing on them).

import { chromium } from 'playwright';
import { createTilesServer } from '../../server.js';
import { quietOf } from '../quiet.js';

export { quietOf };

export const MAX_CLS = 0.02;
// The app's user in API mode without sign-in (the development identity), in each role.
export const ROLES = ['viewer', 'engineer', 'admin'];
// How late each GET is answered: long enough that every skeleton is drawn (they show after 300 ms).
const SLOW_GET_MS = 600;
export const SIZES = [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 768, height: 1024 }, // a tablet held upright: below 960 px, a list and its record one at a time
  { width: 390, height: 844 }, // a phone
];
export let browser;
let server;
export let httpBase;

export async function startBrowser() {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
}

export async function stopBrowser() {
  await browser?.close();
  server?.close();
}

// From the first script: every layout shift that no input caused, with what moved.
function observeShifts() {
  window.layoutShifts = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (!e.hadRecentInput)
        window.layoutShifts.push({
          value: e.value,
          moved: e.sources.map((s) => {
            const n = s.node instanceof Element ? s.node : s.node?.parentElement;
            const what = n
              ? `${n.tagName.toLowerCase()}${n.className ? `.${String(n.className).split(' ').join('.')}` : ''}`
              : '?';
            return `${what} y${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)}`;
          }),
        });
  }).observe({ type: 'layout-shift', buffered: true });
}

// The app asks for Inter, which it doesn't ship: most people see their system's sans-serif, wider
// or narrower, and text wraps where it will. The guard reads every page in DejaVu Sans (wider than
// Inter; Ubuntu's default, on CI's runner and here), so local runs measure what CI does and a page
// must hold its shape when its words take more room.
const FONT = 'DejaVu Sans';
export async function useFont(page) {
  await page.addInitScript(wideFont, process.env.TILES_CLS_FONT ?? FONT);
}
function wideFont(font) {
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `:root { --font: '${font}', sans-serif; }`;
    document.head.append(style);
  });
}

// Waits until `page` has loaded, every request of it is answered and none was asked for in half a second;
// made before the page is gone to. Not Playwright's 'networkidle', which can wait for ever on a slow machine
// (#685): called idle in a pause before the page's own files are asked for, it is taken back at the `load`
// event, and its timer isn't started again. What it waited for is in the message, with `where`.
const QUIET_MS = 500;
export function quietOf(page, where, most = 30_000) {
  const began = Date.now();
  const asked = new Map(); // each request, and how it went
  const open = new Set();
  let last = began;
  const note = (how) => (q) => {
    last = Date.now();
    asked.set(q, `${asked.get(q) ?? ''} ${how} ${last - began} ms`);
    if (how === 'asked') open.add(q);
    else open.delete(q);
  };
  page.on('request', note('asked'));
  page.on('requestfinished', note('answered'));
  page.on('requestfailed', note('failed'));
  return async () => {
    const until = Date.now() + most;
    // A page at work may be about to ask for more: it answers once it is free.
    const loaded = () => page.evaluate(() => document.readyState === 'complete').catch(() => false);
    const still = () => !open.size && Date.now() - last >= QUIET_MS;
    while (!still() || !(await loaded()) || !still()) {
      if (Date.now() > until)
        throw new Error(
          `${where}: not quiet in ${most} ms, ${open.size} requests without an answer. The last:\n${[...asked]
            .slice(-12)
            .map(([q, how]) => `${q.method()} ${q.url()}${how}`)
            .join('\n')}`,
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
}

// The page's layout shift as it loads: opened in a fresh tab, read once everything has arrived (in
// `context`, a browser that has been here before; in `lang`, the browser's own language otherwise).
// Without an `apiUrl`, the sample site (#654), its files as late as answers.
// `later`: paths answered later still, [RegExp, ms], as real answers don't come together.
// A GET whose path matches `fail` is refused, as late as the others are answered.
// `from`: gone to from this page, once it is all there, and measured from then on; `point`: as a person does,
// the menu's link to its page pointed at for a moment first; `again`: `route` was open before, in this tab.
export async function shiftOnLoad(
  apiUrl,
  route,
  size,
  { context = null, lang = '', fail = null, later = [], from = null, point = false, again = false } = {},
) {
  // The font goes in as an inline style, which the app's Content-Security-Policy refuses (as it
  // should): these tabs bypass the policy, for the test's style only.
  const page = await (context ? context.newPage() : browser.newPage({ viewport: size, bypassCSP: true }));
  const where = `${route || 'home'} at ${size.width}×${size.height}${lang && ` in ${lang}`}`;
  const quiet = quietOf(page, where);
  try {
    await useFont(page);
    await page.addInitScript(observeShifts);
    if (apiUrl)
      await page.route(`${apiUrl}/**`, async (r) => {
        const get = r.request().method() === 'GET';
        const { pathname } = new URL(r.request().url());
        const more = later.find(([path]) => path.test(pathname))?.[1] ?? 0;
        if (get) await new Promise((resolve) => setTimeout(resolve, SLOW_GET_MS + more));
        if (get && fail?.test(pathname))
          return r
            .fulfill({
              status: 500,
              headers: { 'access-control-allow-origin': '*' },
              json: { detail: 'It broke', code: 'broke', params: {} },
            })
            .catch(() => {});
        await r.continue().catch(() => {}); // the tab may close while a late answer waits
      });
    // A page's own file (js/lib/pages.ts) late too, so its loading state is what it replaces.
    await page.route('**/js/page-*.js*', async (r) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_GET_MS));
      await r.continue().catch(() => {});
    });
    const query = new URLSearchParams({ ...(apiUrl && { api: apiUrl }), ...(lang && { lang }) }).toString();
    await page.goto(`${httpBase}${query && `?${query}`}#/${from && !again ? from : route}`);
    await page.waitForSelector('#view h1');
    if (from) {
      const idle = async () => {
        await quiet();
        await page.waitForFunction(() => !document.querySelector('#view [aria-busy="true"]'));
        await quiet();
      };
      // Until the other page is drawn: on a slow machine this one would still be there, and measured or gone
      // back to as it was.
      const drawn = (was) => page.waitForFunction((title) => document.title !== title, was);
      await idle();
      if (again) {
        const was = await page.title();
        await page.evaluate((to) => (location.hash = `#/${to}`), from);
        await drawn(was);
        await idle();
      }
      if (point) {
        await page.dispatchEvent(`#nav a[href="#/${route.split('/')[0]}"]`, 'pointerover');
        await page.waitForTimeout(SLOW_GET_MS + 200);
      }
      const was = await page.title();
      await page.evaluate((to) => {
        window.layoutShifts = [];
        location.hash = `#/${to}`;
      }, route);
      await drawn(was);
    }
    await page.waitForSelector('#view:not(:has([data-page-loading]))');
    await quiet();
    // The style guide shows skeletons as examples: they never finish.
    if (route !== 'styleguide')
      await page
        .waitForFunction(() => !document.querySelector('#view [aria-busy="true"]'), null, { timeout: 15_000 })
        .catch(async () => {
          const busy = await page.evaluate(() =>
            document.querySelector('#view [aria-busy="true"]')?.outerHTML.slice(0, 200),
          );
          throw new Error(`${where} still loading: ${busy}`);
        });
    // Answers that start other requests (a page's second step), and the frames that draw them.
    await quiet();
    await page.waitForTimeout(SLOW_GET_MS + 400);
    const shifts = await page.evaluate(() => window.layoutShifts);
    return { cls: shifts.reduce((sum, s) => sum + s.value, 0), shifts };
  } finally {
    await page.close();
  }
}
