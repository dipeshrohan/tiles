// Answers held back in the browser, so a test decides the order they arrive in.

// Waits for what must happen, saying what didn't rather than waiting for ever.
export async function inTime(promise, otherwise) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(otherwise)), 5000)));
  await Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// The next answer from an address, as it is now, but delivered later. Held in the browser, which would
// otherwise queue a second read of the same address behind it.
export async function holdAnswer(t, page, ending, method = 'GET') {
  let deliver;
  let took = null;
  const wait = new Promise((r) => (deliver = r));
  const answered = new Promise((r) => (took = r));
  t.after(() => deliver()); // a test that fails doesn't leave it held
  await page.route(
    (url) => url.pathname.endsWith(ending),
    async (route) => {
      if (!took || route.request().method() !== method) return route.fallback();
      const arrived = took;
      took = null;
      const response = await route.fetch();
      arrived();
      await wait;
      await route.fulfill({ response }).catch(() => undefined); // the page may be closed by now
    },
  );
  return { taken: () => inTime(answered, `${ending} was not asked for`), deliver };
}

export const settled = (page) => page.waitForTimeout(300); // time for what must not happen
