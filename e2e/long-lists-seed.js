// Long lists on every page that has one (60 warnings, reviews, insights, documents and work orders)
// and 4 signals of 2 hours to plot; gives the signals' ids.
export async function seedLongLists(fake, apiUrl) {
  const site = '11111111-1111-1111-1111-111111111111';
  const post = (path, body, type = 'application/json') =>
    fetch(`${apiUrl}/sites/${site}${path}`, {
      method: 'POST',
      headers: { 'content-type': type, 'x-tiles-user': 'demo@example.com' },
      body,
    });
  const now = Date.now();
  const at = (m) => new Date(now - m * 60_000).toISOString();
  const tags = Array.from({ length: 4 }, (_, i) => `press${i}.temp`);
  fake.addSignals(
    tags.map((tag, n) => ({
      tag,
      unit: 'bar',
      readings: Array.from({ length: 120 }, (_, i) => ({ at: at(120 - i), value: 10 + n + (i % 7) })),
    })),
  );
  const ids = (
    await (
      await fetch(`${apiUrl}/sites/${site}/signals?q=press`, { headers: { 'x-tiles-user': 'demo@example.com' } })
    ).json()
  ).signals.map((s) => s.id);
  for (let i = 0; i < 60; i++) {
    fake.raiseWarning(`line${i}.friction`, [], { started_at: at(600 + i), last_at: at(590 + i), peak: 2600 });
    fake.requestReviewAs(
      'maria@example.com',
      [{ kind: 'addNode', node: { id: `line-${i}`, type: 'Line', label: `Line ${i}`, props: {} } }],
      `add line ${i}`,
    );
    await post(
      '/insights',
      JSON.stringify({
        title: `Finding ${i}`,
        source: { kind: 'series', signals: [ids[0]], start: at(120), end: at(0) },
      }),
    );
    await post(
      `/documents?title=${encodeURIComponent(`SOP ${i}`)}&filename=sop.txt`,
      `The text of SOP ${i}.`,
      'text/plain',
    );
    await post('/work-orders', JSON.stringify({ source: 'manual', title: `Check press ${i}`, priority: 'medium' }));
  }
  return ids;
}
