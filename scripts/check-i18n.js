// The message catalogue's check (U6.01), run by `npm run lint`:
// - every locale in js/i18n/ has exactly English's keys, and every key English has is used;
// - a view moved to the catalogue writes no words of its own: a text node between tags, or a
//   quoted phrase (a capital, then words), is reported with its file and line. Views not moved yet
//   are listed in scripts/i18n-pending.json; the list only shrinks.
// - no code lower-cases words on their way to the page (#613): German nouns keep their capital, so a
//   message writes them itself (whole, by `select`, or `{label, lower}` where the language does).
// `// i18n-ok` at the end of a line lets that line through (a tag name, a unit, a format).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = join(import.meta.dirname, '..');
const read = (f) => readFileSync(join(root, f), 'utf8');

const walk = (dir) =>
  readdirSync(join(root, dir)).flatMap((f) => {
    const path = `${dir}/${f}`;
    if (statSync(join(root, path)).isDirectory()) return walk(path);
    return /\.ts$/.test(f) ? [path] : [];
  });

// The literal text of a source file: each quoted string and each static part of a template, with
// its line, and whether an expression comes right before or after it (`${…}`). Comments skipped.
export function pieces(src) {
  const out = [];
  let i = 0;
  let line = 1;
  const stack = []; // open templates, by the depth of braces in their expression
  let depth = 0;
  const take = (quote) => {
    // From after the opening quote to the closing one (or, in a template, to the next `${`).
    let text = '';
    const start = line;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        text += src[i + 1] ?? '';
        i++;
        continue;
      }
      if (c === '\n') line++;
      if (c === quote) {
        i++;
        return { text, line: start, end: 'quote' };
      }
      if (quote === '`' && c === '$' && src[i + 1] === '{') {
        i += 2;
        return { text, line: start, end: 'expr' };
      }
      text += c;
    }
    return { text, line: start, end: 'eof' };
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2);
      const stop = close < 0 ? src.length : close + 2;
      line += (src.slice(i, stop).match(/\n/g) ?? []).length;
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      const p = take(c);
      out.push({ text: p.text, line: p.line, quoted: true, before: false, after: false });
      continue;
    }
    if (c === '`') {
      i++;
      const p = take('`');
      out.push({ text: p.text, line: p.line, quoted: false, before: false, after: p.end === 'expr' });
      if (p.end === 'expr') {
        stack.push(depth);
        depth = 0;
      }
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (depth === 0 && stack.length) {
        // Back in the template after its expression.
        i++;
        const p = take('`');
        out.push({ text: p.text, line: p.line, quoted: false, before: true, after: p.end === 'expr' });
        if (p.end !== 'expr') depth = stack.pop() ?? 0;
        else depth = 0;
        continue;
      }
      depth--;
    }
    i++;
  }
  return out;
}

// Words a person would read: two letters or more, not only digits, signs and arrows.
const WORDS = /[A-Za-z]{2,}/;
const ATTRS = /\b(?:aria-label|title|placeholder|alt|data-tooltip)="([^"]*)"/g;
const LABEL_ARG =
  /(?:button|linkButton|toast|title|label|body|lead|eyebrow|placeholder|message|confirm|heading|says|description)\s*[:(,]\s*$/;

// Files whose words are content, translated as content rather than as messages: the glossary
// (made from docs/ui/glossary.md), the demo plant's data, the style guide's code samples, icons.
export const CONTENT = new Set([
  'js/lib/glossary-data.ts',
  'js/lib/data.ts',
  'js/lib/styleguide.ts',
  'js/lib/icon-data.ts',
  'js/lib/i18n.ts',
  'js/lib/sample-roi-text.ts', // a document the API writes in English
]);

export function findText(src) {
  const lines = src.split('\n');
  // The line up to a piece's opening quote.
  const rowBefore = (p, text) => {
    const row = lines[p.line - 1] ?? '';
    const at = row.indexOf(text);
    return at > 0 ? row.slice(0, at - 1) : '';
  };
  const ok = (line) => /\/\/ i18n-ok\b/.test(lines[line - 1] ?? '');
  const found = [];
  const add = (line, text) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (t && WORDS.test(t) && !ok(line)) found.push({ line, text: t });
  };
  const all = pieces(src);
  all.forEach((p) => {
    const text = p.text;
    if (/[<>]/.test(text)) {
      // Markup: the text between tags, and at the ends next to an expression.
      const runs = text.split(/<[^<>]*>/);
      runs.forEach((whole, j) => {
        const first = j === 0;
        const last = j === runs.length - 1;
        let run = whole;
        // A tag begun before an expression ends in this part (`… ${x} /> Words`), or one begins in it
        // and ends after the next (`Words <a href="${x}">`): the words are past or before it.
        if (first && p.before && run.includes('>')) run = run.slice(run.lastIndexOf('>') + 1);
        if (last && p.after && run.includes('<')) run = run.slice(0, run.indexOf('<'));
        if (first && !p.before && !text.trimStart().startsWith('<')) return; // not after a tag
        if (last && !p.after && !text.trimEnd().endsWith('>')) return;
        // A run cut by an unclosed tag (an attribute list) is not text.
        if (/[<>"=]/.test(run)) return;
        add(p.line, run);
      });
      for (const m of text.matchAll(ATTRS)) if (!/^\s*$/.test(m[1])) add(p.line, m[1]);
      return;
    }
    // A sentence or label: a capital, a word, then more words (or one word where words go: a label, a
    // table's headers).
    if (/^[A-Z][A-Za-z’']*[a-z][A-Za-z’']*(?:[ ,.:?!…][^]*)?$/.test(text) || /^[A-Z]{2,}\s+[a-z]/.test(text)) {
      const row = lines[p.line - 1] ?? '';
      const at = row.indexOf(text);
      const before = at > 0 ? row.slice(0, at - 1) : ''; // up to the opening quote
      if (text.includes(' ') || text.endsWith('…') || LABEL_ARG.test(before) || /\bheaders\s*:\s*\[/.test(row))
        add(p.line, text);
    } else if (
      p.quoted &&
      /\b(?:placeholder|lead|body|title|label|message|description)\s*:\s*$/.test(rowBefore(p, text)) &&
      /[a-z]{2,}/.test(text)
    )
      add(p.line, text); // what goes in a label, whatever its first letter: `placeholder: 'e.g. …'`
    else if (!p.quoted && (p.before || p.after) && /(^|\s)[a-z]{2,}\s+[a-z]{2,}/.test(text) && !/[{};=]/.test(text))
      add(p.line, text); // words around an expression: `${n} warnings waiting`
  });
  return found;
}

// Lower-casing (#613), found with TypeScript's parser: words from `t()`, or any text on its way to the
// page: into a message's values, `esc()`, markup or a component, also through a const or a function of
// the same file. Text lower-cased to search or compare is fine.
const LOWER = new Set(['toLowerCase', 'toLocaleLowerCase']);
const SAYS = new Set(['t', 'tHtml', 'tKnown']);
const SHOWS = new Set(
  [...SAYS, 'esc', 'toast', 'button', 'iconButton', 'linkButton', 'badge', 'chip', 'card', 'pageHead', 'field'].concat(
    ['input', 'select', 'options', 'table', 'kv', 'tabs', 'emptyState', 'errorState', 'loadingState', 'term'],
    ['confirmDialog', 'loadFailed', 'announce', 'textContent', 'innerHTML', 'innerText', 'title'],
  ),
);
const COMPARES = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'has', 'get', 'match', 'search', 'test']);
const SAME_TEXT = /^(?:trim\w*|slice|substring|replace(?:All)?|concat|join|map|normalize|toString)$/;

export function findLowered(source, file = 'x.ts') {
  if (!/LowerCase|inSentence/.test(source)) return []; // parsing is slow
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lines = source.split('\n');
  const nameOf = (e) => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '');
  const all = (node, test, out = []) => {
    if (test(node)) out.push(node);
    ts.forEachChild(node, (n) => void all(n, test, out));
    return out;
  };
  const says = (node) => all(node, (n) => ts.isCallExpression(n) && SAYS.has(nameOf(n.expression))).length > 0;
  const seen = new Set();
  // Where a value goes: 'shown', 'compared', or null when it is neither here.
  const goes = (node) => {
    let at = node;
    for (let up = at.parent; up; at = up, up = up.parent) {
      if (ts.isPropertyAccessExpression(up) && ts.isCallExpression(up.parent) && up.parent.expression === up) {
        if (COMPARES.has(up.name.text)) return 'compared';
        if (!SAME_TEXT.test(up.name.text)) return null;
        up = up.parent; // the text it gives
      } else if (ts.isCallExpression(up)) {
        const name = nameOf(up.expression);
        if (name === 'setAttribute')
          return /^.(?:title|alt|placeholder|aria-[a-z]+)\b/.test(up.arguments[0].getText(sf)) ? 'shown' : null;
        if (SHOWS.has(name)) return 'shown';
        if (COMPARES.has(name)) return 'compared';
        if (!SAME_TEXT.test(name)) return null;
      } else if (ts.isBinaryExpression(up)) {
        const op = up.operatorToken.getText(sf);
        if (/^[!=]==?$|^[<>]=?$/.test(op)) return 'compared';
        if (op === '=' && at === up.right) return SHOWS.has(nameOf(up.left)) ? 'shown' : uses(up.left);
        if (op === '+' && /['"`][^'"`]*<\/?[a-z]/i.test(up.getText(sf))) return 'shown';
      } else if (ts.isTemplateExpression(up)) {
        if (/<\/?[a-z]/i.test(up.getText(sf))) return 'shown';
      } else if (ts.isVariableDeclaration(up)) return uses(up.name);
      else if (ts.isFunctionLike(up)) {
        if (up.name) return uses(up.name);
        // An unnamed one: `const lower = (s) => …`, or what `.replace()` and `.map()` are given.
      } else if (ts.isConditionalExpression(up) && up.condition === at) return null;
      else if (ts.isBlock(up) && !ts.isReturnStatement(at)) return null;
      else if (ts.isSourceFile(up)) return null;
    }
    return null;
  };
  // The block (or file) that declares a name, seen from where it is written.
  const scopeOf = (name) => {
    for (let up = name.parent; up; up = up.parent) {
      if (up.parameters?.some((p) => ts.isIdentifier(p.name) && p.name.text === name.text)) return up;
      if (!ts.isBlock(up) && !ts.isSourceFile(up)) continue;
      const declares = up.statements.some((x) =>
        ts.isVariableStatement(x)
          ? x.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name.text)
          : ts.isFunctionDeclaration(x) && x.name?.text === name.text,
      );
      if (declares) return up;
    }
    return null;
  };
  // Where the uses of a name take it.
  const uses = (name) => {
    const scope = ts.isIdentifier(name) ? scopeOf(name) : null;
    if (!scope || seen.has(name.text)) return null;
    seen.add(name.text);
    const found = all(
      scope,
      (n) =>
        ts.isIdentifier(n) &&
        n !== name &&
        n.text === name.text &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
        !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
        scopeOf(n) === scope,
    ).map((n) => goes(ts.isCallExpression(n.parent) && n.parent.expression === n ? n.parent : n));
    return found.includes('shown') ? 'shown' : (found.find(Boolean) ?? null);
  };
  return all(
    sf,
    (n) => ts.isCallExpression(n) && (LOWER.has(nameOf(n.expression)) || nameOf(n.expression) === 'inSentence'),
  ).flatMap((call) => {
    seen.clear();
    const { line } = sf.getLineAndCharacterOfPosition(
      (ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call).getStart(sf),
    );
    const to = goes(call);
    if (to !== 'shown' && (to === 'compared' || !says(call))) return [];
    return /\/\/ i18n-ok\b/.test(lines[line]) ? [] : [{ line: line + 1, text: call.getText(sf) }];
  });
}

// The keys index.html names for its fixed words (`data-i18n`, `data-i18n-label`…), put in by
// js/lib/static-text.ts at start-up.
export function htmlKeys(html) {
  return new Set([...html.matchAll(/\sdata-i18n(?:-[a-z]+)?="([^"]+)"/g)].map((m) => m[1]));
}

// A message's ICU shape: its {values}, and its plurals and selects with what is inside them, in any
// order, so a translation can move them. A select keeps its option keys; a plural's keys are the
// language's own (pluralProblems), so the shape has what its options hold together, and whether
// every option says the number (#).
export function shape(message) {
  const closing = (t, open) => {
    let depth = 0;
    for (let i = open; i < t.length; i++) {
      if (t[i] === '{') depth++;
      else if (t[i] === '}' && --depth === 0) return i;
    }
    return -1;
  };
  const parts = [];
  for (let i = 0; ;) {
    const open = message.indexOf('{', i);
    if (open < 0) break;
    const end = closing(message, open);
    if (end < 0) return 'unbalanced';
    const [name, kind, ...rest] = message.slice(open + 1, end).split(',');
    if (kind === undefined || kind.trim() === 'lower')
      parts.push(`{${name.trim()}}`); // `lower` is the language's own
    else {
      const body = rest.join(',');
      const options = [];
      for (let k = 0; ;) {
        const o = body.indexOf('{', k);
        if (o < 0) break;
        const e = closing(body, o);
        options.push([body.slice(k, o).trim(), body.slice(o + 1, e)]);
        k = e + 1;
      }
      if (kind.trim() === 'plural') {
        const inside = [...new Set(options.flatMap(([, b]) => shape(b).match(/\{[^{}]*\}/g) ?? []))].sort();
        const hash = options.length > 0 && options.every(([, b]) => b.includes('#'));
        parts.push(`{${name.trim()},plural,${inside.join('')}${hash ? ',#' : ''}}`);
      } else
        parts.push(
          `{${name.trim()},${kind.trim()},${options
            .map(([key, b]) => `${key}:${shape(b)}`)
            .sort()
            .join('|')}}`,
        );
    }
    i = end + 1;
  }
  return parts.sort().join('');
}

// A message's arguments, nested ones too: [{ name, kind, options: [[key, body]] }].
function args(message) {
  const closing = (t, open) => {
    let depth = 0;
    for (let i = open; i < t.length; i++) {
      if (t[i] === '{') depth++;
      else if (t[i] === '}' && --depth === 0) return i;
    }
    return -1;
  };
  const out = [];
  for (let i = 0; ;) {
    const open = message.indexOf('{', i);
    if (open < 0) break;
    const end = closing(message, open);
    if (end < 0) break;
    const [name, kind, ...rest] = message.slice(open + 1, end).split(',');
    if (kind !== undefined) {
      const body = rest.join(',');
      const options = [];
      for (let k = 0; ;) {
        const o = body.indexOf('{', k);
        if (o < 0) break;
        const e = closing(body, o);
        options.push([body.slice(k, o).trim(), body.slice(o + 1, e)]);
        k = e + 1;
      }
      out.push({ name: name.trim(), kind: kind.trim(), options });
      for (const [, b] of options) out.push(...args(b));
    }
    i = end + 1;
  }
  return out;
}

// A plural's options that the language doesn't have (its Intl.PluralRules categories, or =n), or a
// missing `other`.
export function pluralProblems(message, locale) {
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  const problems = [];
  for (const a of args(message).filter((a) => a.kind === 'plural')) {
    const keys = a.options.map(([k]) => k);
    if (!keys.includes('other')) problems.push(`{${a.name}} has no "other"`);
    for (const k of keys)
      if (!/^=\d+$/.test(k) && !categories.includes(k))
        problems.push(`{${a.name}}: "${k}" isn't a plural form in ${locale}`);
  }
  return problems;
}

export function check(css = read('css/styles.css')) {
  const problems = [];
  const en = JSON.parse(read('js/i18n/en.json'));
  const keys = Object.keys(en);
  for (const f of readdirSync(join(root, 'js/i18n')).filter((f) => f.endsWith('.json') && f !== 'en.json')) {
    const messages = JSON.parse(read(`js/i18n/${f}`));
    const other = Object.keys(messages);
    for (const k of keys.filter((k) => !other.includes(k))) problems.push(`js/i18n/${f}: missing ${k}`);
    for (const k of other.filter((k) => !keys.includes(k))) problems.push(`js/i18n/${f}: not in English: ${k}`);
    // The same values, plurals and selects with the same option keys, and some words (U6.03).
    for (const k of keys.filter((k) => other.includes(k))) {
      if (!String(messages[k]).trim()) problems.push(`js/i18n/${f}: ${k} is empty`);
      else if (shape(messages[k]) !== shape(en[k])) problems.push(`js/i18n/${f}: ${k} doesn't have English's {values}`);
      else
        for (const p of pluralProblems(messages[k], f.replace(/\.json$/, '')))
          problems.push(`js/i18n/${f}: ${k}: ${p}`);
    }
  }
  // Every key is used somewhere (a key named whole, or a family named by its prefix: `t(`warnings.status.${s}`)`).
  const code = walk('js')
    .filter(
      (f) => f !== 'js/tiles.bundle.js' && !/^js\/(messages-[\w-]+|page-[\w-]+|help-data|glossary-data)\.js$/.test(f),
    )
    .map(read)
    .join('\n');
  const fromHtml = htmlKeys(read('index.html'));
  const quoted = new Set([...code.matchAll(/(['"])([\w.-]+)\1/g)].map((m) => m[2])); // most keys, at once
  for (const k of keys) {
    if (fromHtml.has(k) || quoted.has(k)) continue;
    // `api.*` are the API's error codes (errors.py), checked by api/tests/test_errors.py.
    if (k.startsWith('api.')) continue;
    const family = k.slice(0, k.lastIndexOf('.') + 1);
    if (!code.includes(`'${k}'`) && !code.includes(`"${k}"`) && !code.includes(`\`${family}\${`))
      problems.push(`js/i18n/en.json: ${k} is not used`);
  }
  const pending = new Set(JSON.parse(read('scripts/i18n-pending.json')));
  for (const f of ['js/app.ts', ...walk('js/views'), ...walk('js/lib')].filter(
    (f) => !pending.has(f) && !CONTENT.has(f),
  )) {
    const src = read(f);
    for (const { line, text } of findText(src)) problems.push(`${f}:${line}: "${text}" is not from the catalogue`);
    for (const { line, text } of findLowered(src, f))
      problems.push(`${f}:${line}: ${text} lower-cases words a page shows: the message writes them (#613)`);
  }
  // Nor does the stylesheet.
  css.split('\n').forEach((row, i) => {
    if (/text-transform:\s*(?:lowercase|capitalize)/.test(row))
      problems.push(`css/styles.css:${i + 1}: changes the case of translated words (#613)`);
  });
  for (const f of pending)
    if (!statSync(join(root, f), { throwIfNoEntry: false })) problems.push(`${f}: listed as pending, but gone`);
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = check();
  for (const p of problems) console.error(p);
  if (problems.length) {
    console.error(`\n${problems.length} problem(s): words on pages come from js/i18n/en.json (U6.01).`);
    process.exit(1);
  }
}
