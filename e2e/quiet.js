// Waiting for a quiet network, for the browser tests. Not Playwright's own network-idle wait, which can
// wait for ever on a slow machine (#685, #686): called idle in a pause before the page's own files are
// asked for, it is taken back at the `load` event, and its timer isn't started again. It also stays
// "idle" once it has been, so a later call on the same page doesn't wait at all.
// Times are `performance.now()`'s: a test may mock Node's Date (print.test.js).

const QUIET_MS = 500;

// A wait until `page` has loaded, every request of it is answered and half a second has passed since the
// wait began and since any request was asked for or answered (so that a check that something did not
// happen gives it the time to); made before the page is gone to. What it waited for is in the message, with `where` (else its address).
export function quietOf(page, where = '', most = 30_000) {
  const began = performance.now();
  const asked = new Map(); // each request, and how it went
  const open = new Set();
  let last = began;
  const note = (how) => (q) => {
    last = performance.now();
    asked.set(q, `${asked.get(q) ?? ''} ${how} ${Math.round(last - began)} ms`);
    if (how === 'asked') open.add(q);
    else open.delete(q);
  };
  page.on('request', note('asked'));
  page.on('requestfinished', note('answered'));
  page.on('requestfailed', note('failed'));
  // A page left for another document (a reload, a new address) may never say how its requests went: once
  // the new one is answered, they are no longer waited for, nor those it asked for after that, until the
  // new one took its place. An answer that leaves the page where it is (no content, a download said to be
  // one) drops none; a download the browser only guesses by its type does.
  let next = null; // the new document's request, answered but not shown yet
  const drop = (q) => {
    for (const other of open) if (other !== q) open.delete(other);
  };
  page.on('response', (r) => {
    const q = r.request();
    const stays = [204, 205].includes(r.status()) || /^attachment/i.test(r.headers()['content-disposition'] ?? '');
    if (!stays && q.isNavigationRequest() && q.frame() === page.mainFrame()) drop((next = q));
  });
  page.on('framenavigated', (frame) => {
    if (next && frame === page.mainFrame()) drop(next);
    if (frame === page.mainFrame()) next = null;
  });
  page.on('requestfailed', (q) => {
    if (q === next) next = null; // a download after all: the page stays
  });
  return async () => {
    const called = performance.now();
    const until = called + most;
    // A page at work may be about to ask for more: it answers once it is free.
    const loaded = () => page.evaluate(() => document.readyState === 'complete').catch(() => false);
    const still = () => !open.size && performance.now() - Math.max(last, called) >= QUIET_MS;
    while (!still() || !(await loaded()) || !still()) {
      if (performance.now() > until)
        throw new Error(
          `${where || page.url()}: not quiet in ${most} ms, ${open.size} requests without an answer. Those, then the last:\n${[
            ...[...asked].filter(([q]) => open.has(q)),
            ...[...asked].slice(-12),
          ]
            .map(([q, how]) => `${q.method()} ${q.url()}${how}`)
            .join('\n')}`,
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
}

const waits = new WeakMap();

// A new page, its requests counted from now on, so that `quiet(page)` can be asked at any time.
export function track(page, most) {
  waits.set(page, quietOf(page, '', most));
  return page;
}

export function quiet(page) {
  const wait = waits.get(page);
  if (!wait) throw new Error('quiet() needs a page given to track() when it was made');
  return wait();
}
