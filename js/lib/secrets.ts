// What may not be shown of names and values people typed (T1.18, the audit log): a field or property
// named like a secret, in English or German, and in any text a URL's password and secret query
// values, `name=value` pairs named like a secret, and Microsoft's webhook addresses. A secret under
// an ordinary name can't be told from any other value. Where a name could be either, it is hidden.

const MASK = '•••';

// Lower case, a space between its words: "clientKey", "client_key" and "Client-Key" are " client key ".
const words = (name: string): string =>
  ` ${name
    .normalize('NFC')
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}]+/gu, ' ')
    .trim()} `;

const NAMES: readonly RegExp[] = [
  // Anywhere in the name (token_hash, tokens, Passwörter).
  /token|secret|passw(?:or|ör|oer)?[dt]|passphrase|pwd|kennw(?:o|ö|oe)rt|credential|webhook|authori[sz]ation|bearer|cookie/,
  /geheim(?:nis|schl|code|wort|zahl)|zugangs ?(?:daten|code|kenn)|anmeldedaten|verbindungszeichen/,
  // As a word of its own.
  / (?:o?auth|psk|dsn|sas|otp|totp|puk|jwt|creds?|pw|geheim|schl(?:ü|ue)ssel) /,
  // A key by what it opens: not key_figure, a torque key (Drehmomentschlüssel) or Schlüsselweite.
  /api ?key|(?:private|shared|client|server|master|session|access|account|storage|data|signing|encryption|licen[cs]e|ssh|security|service|admin|root|user|device|host|network|wifi|wlan|aes|hmac) ?keys? /,
  /(?:api|zugangs|zugriffs|lizenz|sitzungs|signatur|sicherheits|verschlüsselungs|privat) ?schl(?:ü|ue)ssel /,
  / (?:conn|connection) ?(?:string|str) | (?:session|sitzungs) ?id /,
  / (?:(?:sicherheits|entsperr|freischalt|security|unlock|access) ?codes?|passcodes?) /,
  // A PIN, not a guide pin; a pass (or its code) that ends the name, not a pass count or a weld pass.
  /^ pin $| pin ?(?:code|nummer) |(?:hmi|plc|sps|user|admin|operator|login|access|security|sim|device|door|card|web|panel|app|unlock|zugangs|bediener|benutzer|geräte) ?pin /,
  // The PIN of something, as the whole name: not a pin on the operator's side.
  /^ pin (?:(?:der|des|für|die|das|den|of|for|the) ){0,2}(?:hmi|plc|sps|user|admin|operator|login|bedieners?|benutzers?) $/,
  /(?:smtp|imap|ftp|mail|db|sql|user|admin|root)pass $| (?<! (?:first|second|third|last|final|single|double|multi|weld|welding|roll|rolling|grinding|high|low|band|by|through|one|per) )pass (?:codes? )?$/,
];
export const secretName = (name: string): boolean => {
  const said = words(name);
  return NAMES.some((re) => re.test(said));
};

// ---- in a value ----

// The hosts Tiles posts to (notify.py's TEAMS_HOSTS), and Teams' older one: the address is the secret.
const WEBHOOK =
  /((?:[\w-]{1,63}\.){1,10}(?:webhook\.office\.com|logic\.azure\.com|api\.powerplatform\.com)(?::\d+)?|outlook\.office(?:365)?\.com(?=\/webhook))\/[^\s"'<>]+/gi;
// user:password@ after a scheme; a port (host:8080/…) isn't a password.
const USER =
  /\b([a-z][a-z\d+.-]{0,30}:\/\/)([^\s/?#@:]{0,200})(?::(?!\d{1,5}(?:[/?#]|$))(?:[^\s/?#]{0,500}|[^\s@]{0,500}))?@/gi;
const PAIR = /([\p{L}\d_.%-]{1,100}(?: [\p{L}\d_.%-]{1,100}){0,2}) ?= ?/gu;
const QUERY = /^(?:key|sig|signature|sid|session|pass)$/i; // secrets in a URL's query, ordinary words elsewhere

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function pairs(text: string): string {
  let out = '';
  let at = 0;
  PAIR.lastIndex = 0;
  for (let m = PAIR.exec(text); m; m = PAIR.exec(text)) {
    const name = m[1] ?? '';
    const query = /[?&#]/.test(text[m.index - 1] ?? '');
    if (!secretName(decoded(name)) && !(query && QUERY.test(name))) continue;
    const from = PAIR.lastIndex;
    const value = query ? /[^\s&#;]*/y : /"[^"]*"|'[^']*'|[^\s;]*/y; // a connection string's ends at ;
    value.lastIndex = from;
    const end = from + (value.exec(text)?.[0].length ?? 0);
    if (end === from) continue;
    out += text.slice(at, from) + MASK;
    PAIR.lastIndex = at = end;
  }
  return out + text.slice(at);
}

export const maskSecrets = (text: string): string =>
  pairs(
    text.replace(WEBHOOK, `$1/${MASK}`).replace(USER, (all: string, scheme: string, user: string) =>
      all.length > scheme.length + user.length + 1
        ? `${scheme}${user}:${MASK}@`
        : /^http/i.test(scheme) && user
          ? `${scheme}${MASK}@` // a token in place of the user's name
          : all,
    ),
  );
export const isMasked = (text: string): boolean => text.includes(MASK);
