// Per-browser persistence. Storage can be missing, blocked (reading `localStorage` then throws), full
// or blocked later: every access goes through `local` and `tab`, which never throw and keep what the
// browser refuses for as long as the page is open, so the app works and only a reload forgets (#644).
// Lint refuses the browser's own localStorage and sessionStorage anywhere else in js/.

const PREFIX = 'tiles:';

export interface Kept {
  getItem(key: string): string | null;
  // Whether the browser kept it: false when only this page has it.
  setItem(key: string, value: string): boolean;
  // Whether it is gone from the browser too: false when only this page no longer has it.
  removeItem(key: string): boolean;
  keys(): string[];
  // Another tab changed `key` (null: cleared all): what the browser has counts again.
  changed(key: string | null): void;
  // What was refused is tried again.
  retry(): void;
}

export function guarded(open: () => Storage): Kept {
  // Each value as last read or written here, null when there is none; `refused`: the browser didn't take it.
  const here = new Map<string, { value: string | null; refused: boolean }>();
  const put = (key: string, value: string | null): boolean => {
    let refused = false;
    try {
      if (value === null) open().removeItem(key);
      else open().setItem(key, value);
    } catch {
      refused = true;
    }
    here.set(key, { value, refused });
    return !refused;
  };
  const getItem = (key: string): string | null => {
    const known = here.get(key);
    if (known?.refused) return known.value;
    try {
      const value = open().getItem(key);
      here.set(key, { value, refused: false });
      return value;
    } catch {
      return known?.value ?? null; // blocked since: as it was last seen
    }
  };
  return {
    getItem,
    setItem: put,
    removeItem: (key) => put(key, null),
    keys() {
      let kept: string[] = [];
      try {
        kept = Object.keys(open());
      } catch {
        // only what this page has
      }
      return [...new Set([...kept, ...here.keys()])].filter((k) => getItem(k) !== null);
    },
    changed(key) {
      for (const [k, known] of here) if (key === null || k === key) known.refused = false;
    },
    retry() {
      for (const [k, { value, refused }] of here) if (refused) put(k, value);
    },
  };
}

export const local = guarded(() => globalThis.localStorage); // this browser's, for every tab
export const tab = guarded(() => globalThis.sessionStorage); // this tab's, until it closes

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => local.changed(e.key)); // only another tab's changes
  // There may be room by now, or the storage allowed again.
  window.addEventListener('pagehide', () => {
    local.retry();
    tab.retry();
  });
}

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = local.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback; // not JSON
  }
}

export function save(key: string, value: unknown): void {
  local.setItem(PREFIX + key, JSON.stringify(value));
}

// The keys this app keeps in this browser (without their prefix).
export const storedKeys = (): string[] =>
  local
    .keys()
    .filter((k) => k.startsWith(PREFIX))
    .map((k) => k.slice(PREFIX.length));

export function clearAll(): void {
  for (const k of storedKeys()) local.removeItem(PREFIX + k);
}
