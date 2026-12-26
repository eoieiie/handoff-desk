// Private details in text that is about to leave a desk: contact data, street addresses, ID and card numbers,
// keys, and the words the desk owner marked as personal. Plain code, no model.
// scan() marks them; it never removes anything. The receiver keeps the original (PRIV-01).

const luhn = (digits) => {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
};

const ibanOk = (compact) => {
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const value = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
};

const KEY_PATTERNS = [
  /\bsk-(?:or-)?(?:v1-)?[A-Za-z0-9_-]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bAQ\.[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:api[_ -]?key|secret|token|password|passwd)\s*[:=]\s*["']?[^\s"']{8,}/gi,
];

const DATE_LIKE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}(?:[ T]\d{1,2}:\d{2})?$/;

const isPhone = (raw) => {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 9 || digits.length > 15) return false;
  if (DATE_LIKE.test(raw)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return false;
  if (/,\d{3}/.test(raw)) return false;
  if (/^\+/.test(raw)) return true;
  if (/\(\d{2,4}\)/.test(raw)) return true;
  if (/^\d{2,4}[\s.-]\d{3,4}[\s.-]\d{4}$/.test(raw)) return true;
  if (/^0[1-9]\d?[\s.-]\d{3,4}[\s.-]\d{4}$/.test(raw)) return true;
  if (/^01[016789]\d{7,8}$/.test(raw)) return true;
  return false;
};

// Street addresses: a house number together with a named street, on one line. A street name alone,
// or a number next to an ordinary word, is not an address.
const MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const NAME = "(?:\\p{Lu}[\\p{L}'’.-]*|\\d{1,3}(?:st|nd|rd|th))";
const STREET_PATTERNS = [
  // 12 Elm Street, 221B Baker St, 1600 Pennsylvania Ave
  new RegExp(`(?<![\\p{L}\\p{N}.,:/#$€£-])\\d{1,5}[A-Za-z]?,? (?!${MONTH} St\\b)(?:${NAME} ){1,3}(?<!\\b(?:Google|One) )(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Terrace|Highway|Hwy)(?![\\p{L}\\p{N}])`, "gu"),
  // Elm Street 4, and not "Wall Street 2027" or "Elm Street 4 March"
  new RegExp(`(?<![\\p{L}\\p{N}])(?!The (?:Street|Road|Avenue|Boulevard))(?:${NAME} ){1,3}(?:Street|Road|Avenue|Boulevard),? (?!(?:19|20)\\d{2}(?!\\d))\\d{1,4}[A-Za-z]?(?![\\p{L}\\p{N}%:/-]|[.,]\\d| ${MONTH})`, "gu"),
  // Hauptstraße 12, Berliner Straße 12, Hauptstr. 12
  /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}-]*(?:straße|strasse|str\.)|\p{Lu}[\p{L}-]* (?:Straße|Strasse|Str\.)) \d{1,4}[A-Za-z]?(?![\p{L}\p{N}%:/-]|[.,]\d)/gu,
  // 12 rue de Rivoli
  /(?<![\p{L}\p{N}.,:/#$€£-])\d{1,4}(?: bis| ter)?,? [Rr]ue (?:(?:de la|de|du|des) |de l['’]|d['’])?\p{Lu}[\p{L}'’-]*/gu,
  // 12 Harbor Court, 5 Market Way. These words have other uses ("3 Supreme Court rulings", "1 Easy Way to
  // save"), so the number must not count something else and the next word must not carry on the phrase.
  new RegExp(`(?<![\\p{L}\\p{N}.,:/#$€£-])(?<!\\b(?:[Dd]ay|[Rr]oom|[Tt]able|[Gg]ate|[Oo]ption|[Cc]hoice|[Ll]evel|[Ff]loor|[Pp]hase|[Pp]art|[Ss]tep|[Ww]eek|[Rr]ound|[Pp]age|[Ii]tem|[Ll]ot|[Ss]tage|[Vv]enue|[Hh]all|[Pp]lan|[Vv]ersion|[Cc]ourt) )(?!(?:19|20)\\d{2} )\\d{1,5}[A-Za-z]? (?!${MONTH} )(?:(?!(?:Supreme|High|District|Federal|Tennis|Food|Milky|First|Second|Third|Last|Easy|Best|Better|Right|Only|New|Simple|The|This|That|One|No|Google) )${NAME} ){1,3}(?:Court|Ct|Way|Place|Pl|Square|Sq|Parkway|Pkwy|Crescent|Circle)(?![\\p{L}\\p{N}])(?=$|[^ ]| \\p{Lu}| (?:before|after|by|at|on|and|or|for|from|in|is|until|near|with|where|when|if|today|tonight|tomorrow)\\b)`, "gu"),
];

// Korean road addresses: 한양대학로 55, 테헤란로8길 12, 서울 중구 을지로 30.
// "로" is also a particle ("별도로 2", "총으로 55명"). The particle never follows a final consonant other
// than ㄹ without "으", so 한양대학로 and 테헤란로 can only be names. Any other name needs its city and district.
const KO_ROAD = /(?<![\p{L}\p{N}])((?:[가-힣]{2,7} ){0,4})([가-힣]{2,10}[로길])(\d{1,4}번?길)? ?(?!(?:19|20)\d{2}(?!\d))\d{1,4}(?:-\d{1,4})?(?![\p{N}%:/-]|[.,]\d)(?:(?=(?:에서|에|으로|로|까지|번지|입니다|이고|이며|이에요)(?!\p{L}))|(?!\p{L}| (?:명|개|건|곳|번|대|층|시|일|월|년|원|분|차로|호선|코스)(?!\p{L})))/gu;
const KO_PROVINCE = /^(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)(?:시|도|특별시|광역시|특별자치시|특별자치도)?$/;
const KO_CITY = /^(?!반드시$|.*친구$)[가-힣]{1,4}[시군구]$/;
const KO_NOT_ROAD = /(?:으로|별도로|추가로|새로|서로|바로|따로|그대로|반대로|제대로|경로|통로|항로|산책로|등산로|탐방로|진입로|진출로|보행로|용광로|신작로|진로)$/;

function koreanStreet(m) {
  const words = m[1].trim().split(" ").filter(Boolean);
  const name = m[2];
  if (KO_NOT_ROAD.test(name)) return null;
  let from = words.length;
  while (from > 0 && (/^[가-힣]{1,5}[읍면]$/.test(words[from - 1]) || KO_CITY.test(words[from - 1]) || KO_PROVINCE.test(words[from - 1]))) from--;
  const region = words.slice(from);
  const placed = region.some((w) => KO_CITY.test(w)) && region.length >= 2;
  const last = (name.charCodeAt(name.length - 2) - 0xac00) % 28;
  const onlyAName = name.endsWith("로") && name.length >= 3 && last !== 0 && last !== 8;
  if (!placed && !onlyAName && !(name.endsWith("로") && m[3])) return null;
  const skip = words.slice(0, from).reduce((n, w) => n + w.length + 1, 0);
  return Object.assign([m[0].slice(skip)], { index: m.index + skip });
}

function add(found, kind, label, match, offset = 0) {
  found.push({ kind, label, start: match.index + offset, end: match.index + offset + match[0].length, text: match[0] });
}

/**
 * Find private details.
 * @param {string} text
 * @param {{privateWords?: string[]}} [options]
 * @returns {{kind: string, label: string, start: number, end: number, text: string}[]} sorted, not overlapping
 */
export function scan(text, { privateWords = [] } = {}) {
  const source = String(text ?? "");
  const found = [];
  for (const m of source.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) add(found, "email", "an email address", m);
  for (const re of KEY_PATTERNS) for (const m of source.matchAll(re)) add(found, "key", "a key or token", m);
  for (const m of source.matchAll(/(?<![\w$.,-])\d{3}-\d{2}-\d{4}(?![\w-])/g)) {
    const area = Number(m[0].slice(0, 3));
    if (area !== 0 && area !== 666 && area < 900) add(found, "id", "an ID number", m);
  }
  for (const m of source.matchAll(/(?<![\w-])\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-[1-8]\d{6}(?![\w-])/g)) add(found, "id", "an ID number", m);
  for (const m of source.matchAll(/(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) add(found, "card", "a card number", m);
  }
  for (const m of source.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g)) {
    const compact = m[0].replaceAll(" ", "");
    if (compact.length >= 15 && compact.length <= 34 && ibanOk(compact)) add(found, "account", "a bank account number", m);
  }
  for (const m of source.matchAll(/(?<![\w@$.,-])[+(]?\d[\d\s().-]{7,18}\d(?![\w.,-]*\d)/g)) {
    if (isPhone(m[0].trim())) add(found, "phone", "a phone number", m);
  }
  for (const re of STREET_PATTERNS) for (const m of source.matchAll(re)) add(found, "street", "a street address", m);
  for (const m of source.matchAll(KO_ROAD)) {
    const road = koreanStreet(m);
    if (road) add(found, "street", "a street address", road);
  }
  for (const word of privateWords) {
    const w = String(word).trim();
    if (w.length < 2) continue;
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wordy = /^[\w\s'-]+$/.test(w);
    const re = new RegExp(wordy ? `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])` : escaped, "giu");
    for (const m of source.matchAll(re)) add(found, "word", "a word you marked as personal", m);
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const f of found) {
    const last = kept[kept.length - 1];
    if (last && f.start < last.end) continue;
    kept.push(f);
  }
  return kept;
}

/** Replace each finding with a label, for a copy that may be shown or logged. */
export function redact(text, findings) {
  let out = "";
  let at = 0;
  for (const f of findings) {
    out += text.slice(at, f.start) + `[${f.kind}]`;
    at = f.end;
  }
  return out + text.slice(at);
}

/** Findings reduced to what may be echoed to another agent: the kind and where, never the text. */
export function describeFindings(findings) {
  return findings.map(({ kind, label, start, end }) => ({ kind, label, start, end }));
}
