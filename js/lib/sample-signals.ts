// The sample site's signal catalogue (#654): the list searched and filtered as the API's
// GET /sites/{id}/signals does (api_signals.py), over what the API answered for each signal.
// test/fixtures/sample-signals.json holds both to the same results.
import type { SignalInfo } from './api.ts';

type Listed = Pick<SignalInfo, 'tag' | 'description' | 'source' | 'node_id' | 'node_label'> & {
  quality: Pick<NonNullable<SignalInfo['quality']>, 'badge'> | null;
};

// What the API takes; anything else isn't answered here.
const TAKEN: readonly string[] = ['q', 'source', 'linked', 'quality', 'limit', 'offset'];
export const canList = (query: URLSearchParams): boolean => [...query.keys()].every((k) => TAKEN.includes(k));

// `signals` in tag order.
export function listSignals<T extends Listed>(signals: T[], query: URLSearchParams): { total: number; signals: T[] } {
  const asked = (name: string): string => query.get(name) ?? '';
  const words = asked('q').trim().toLowerCase(); // i18n-ok: to compare, not shown
  const [source, linked, quality] = [asked('source'), asked('linked'), asked('quality')];
  const found = signals.filter(
    (s) =>
      (!words || [s.tag, s.description, s.node_label ?? ''].some((text) => text.toLowerCase().includes(words))) && // i18n-ok: to compare
      (!source || (source === 'manual' ? s.source === source : s.source.startsWith(`${source}:`))) &&
      (!linked || (linked === 'yes') === (s.node_id !== null)) &&
      (!quality || (s.quality?.badge ?? 'unchecked') === quality),
  );
  const from = Number(query.get('offset') ?? 0);
  return { total: found.length, signals: found.slice(from, from + Number(query.get('limit') ?? 100)) };
}
