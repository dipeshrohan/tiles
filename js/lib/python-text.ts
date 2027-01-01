// Numbers, times and JSON written as Python writes them, for what the API puts in a document or a digest to
// the letter (the sample site's ROI report, #654).
export const order = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

// A float: repr(v).
export function float(v: number): string {
  const [digits = '', e = ''] = v.toExponential().split('e');
  const exponent = Number(e);
  if (v && (exponent < -4 || exponent >= 16))
    return `${digits}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  return Number.isInteger(v) ? `${v}.0` : String(v);
}

const thousands = (whole: string): string => whole.replace(/\B(?=(\d{3})+$)/g, ',');

// f"{v:z.2f}", so never "-0.00": a tie goes to the even digit, where toFixed rounds it up. With `grouped`, f"{v:z,.2f}".
export function fixed(v: number, digits: number, grouped = true): string {
  const size = Math.abs(v);
  const exact = size < 1e21 ? size.toFixed(100) : `${BigInt(size)}.${'0'.repeat(100)}`;
  const dot = exact.indexOf('.');
  const cut = digits ? dot + 1 + digits : dot;
  const down = exact.slice(0, cut);
  const tie = /^5?0*$/.test(exact.slice(dot + 1 + digits)) && Number(down.at(-1)) % 2 === 0;
  const [whole = '', rest] = (tie || size >= 1e21 ? down : size.toFixed(digits)).split('.');
  const said = `${grouped ? thousands(whole) : whole}${rest ? `.${rest}` : ''}`;
  return `${v < 0 && /[1-9]/.test(said) ? '-' : ''}${said}`;
}

// f"{v:,}" without the ".0" of a whole number, for a number of 0 or more.
export function entered(v: number): string {
  const [whole = '', rest] = float(v).split('.');
  return `${thousands(whole)}${rest === undefined || rest === '0' ? '' : `.${rest}`}`;
}

// A time in UTC: isoformat(), which leaves out a fraction of nothing.
export const isoformat = (at: number): string =>
  new Date(at).toISOString().replace(/\.(\d{3})Z$/, (_, ms: string) => `${ms === '000' ? '' : `.${ms}000`}+00:00`);

// json.dumps(v, sort_keys=True, separators=(",", ":")): `floats` names the keys whose numbers are floats.
export function dumps(v: unknown, floats: readonly string[], key = ''): string {
  if (typeof v === 'number') return floats.includes(key) ? float(v) : String(v);
  if (Array.isArray(v)) return `[${v.map((x) => dumps(x, floats)).join()}]`;
  if (v && typeof v === 'object') {
    const all = Object.entries(v).sort(([a], [b]) => order(a, b));
    return `{${all.map(([k, x]) => `${dumps(k, floats)}:${dumps(x, floats, k)}`).join()}}`;
  }
  const ascii = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
  return JSON.stringify(v).replace(/[^\x20-\x7e]/g, ascii);
}
