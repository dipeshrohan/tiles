// CSV as historians and spreadsheets write it (RFC 4180): quoted fields may hold
// the delimiter, line breaks and doubled quotes. No dependencies, so the browser
// app stays free of runtime packages.

export type Delimiter = ',' | ';' | '\t';

// Which UTF-16 a file without a byte-order mark is, by its first characters: those of a header are mostly
// Latin, half of whose bytes are 0 then. Null when it isn't UTF-16.
function unmarkedUtf16(bytes: ArrayBuffer): 'utf-16le' | 'utf-16be' | null {
  const start = new Uint8Array(bytes, 0, Math.min(200, bytes.byteLength & ~1));
  const zeros = [0, 0]; // at the even and the odd places
  start.forEach((b, i) => {
    if (b === 0) zeros[i % 2] = (zeros[i % 2] ?? 0) + 1;
  });
  const [even = 0, odd = 0] = zeros;
  if (Math.max(even, odd) * 4 <= start.length) return null;
  return odd > even ? 'utf-16le' : 'utf-16be';
}

// A file's bytes as text: UTF-16 or UTF-8 by its byte-order mark, else UTF-8, and only what isn't UTF-8 as
// Windows-1252, as Excel saves a CSV in Western Europe. `assumed`: read so, for a person to check.
export function decodeText(bytes: ArrayBuffer): { text: string; assumed: boolean } {
  const [a, b, c] = new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength));
  const marked = a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : unmarkedUtf16(bytes);
  if (marked || (a === 0xef && b === 0xbb && c === 0xbf))
    return { text: new TextDecoder(marked ?? 'utf-8').decode(bytes), assumed: false };
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  try {
    const text = utf8.decode(bytes, { stream: true });
    try {
      utf8.decode(); // throws when the file ends within a character
    } catch (e) {
      // Cut short, if it has other characters of more than one byte; else that end is a letter of Windows-1252.
      if (!/[^\0-\x7f]/.test(text)) throw e;
    }
    return { text, assumed: false };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), assumed: true };
  }
}

// The delimiter that splits the first record into the most fields (outside quotes).
// European exports often use ';' because ',' is their decimal separator.
export function detectDelimiter(text: string): Delimiter {
  // The first record: up to the first line break outside quotes (a quoted header may span lines).
  let quoted = false;
  let end = 0;
  for (; end < text.length; end++) {
    const ch = text[end];
    if (ch === '"') quoted = !quoted;
    else if ((ch === '\n' || ch === '\r') && !quoted) break;
  }
  const first = text.slice(0, end);
  let best: Delimiter = ',';
  let bestCount = 0;
  for (const d of [',', ';', '\t'] as const) {
    let count = 0;
    let inside = false;
    for (const ch of first) {
      if (ch === '"') inside = !inside;
      else if (ch === d && !inside) count++;
    }
    if (count > bestCount) [best, bestCount] = [d, count];
  }
  return best;
}

// Rows of fields. A byte-order mark is dropped, blank lines are skipped, and an
// unclosed quote runs to the end of the text (as spreadsheets read it).
export function parseCsv(text: string, delimiter: Delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
    cell = '';
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

// One CSV field as RFC 4180 writes it (quoted when it has a comma, a quote or a line break), and a
// value starting =, +, - or @ kept from running as a formula in a spreadsheet, unless it is only a
// number, alone or with its unit (-0.5 bar). Tables and charts export with it (U5.02, U5.03).
const SIGNED_NUMBER = /^[+-]\d[\d.,]*(?:e[+-]?\d+)?(?: (?:1\/)?[^\s\d+\-*/^&=<>()|!@"'][^()|!=@"\t\r\n]*)?$/i;
export function csvField(v: string | number): string {
  const s = typeof v === 'number' ? String(v) : /^[=+\-@\t\r]/.test(v) && !SIGNED_NUMBER.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
