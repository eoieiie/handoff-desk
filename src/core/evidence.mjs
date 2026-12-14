// Evidence for a reply. A quote counts only when its words are in the request or an
// attached or reference text, once spaces, quote marks and dashes are tidied the same way on both sides (EVID-02). Without any evidence a
// reply cannot be released as done (EVID-01). A passage the reply's own sentence puts in quotation marks is held to the
// same rule, so a true quote in the list cannot carry a made-up one in the text (EVID-02h).

const normalize = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const MIN_QUOTE_CHARS = 12;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;

/** A text cut into its lines and sentences, each tidied the same way as the text itself. */
const linesOf = (text) =>
  String(text ?? "")
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map(normalize)
    .filter(Boolean);

const wordSet = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/**
 * The line of the material that says the most like a quote that is not in it, so a person can read the two
 * side by side. It only counts shared words, so it never needs a model. It looks in the source the quote named first.
 * @returns {{source: string, label: string, line: string} | null}
 */
export function closestLine(quote, sources, sourceId = null) {
  const wanted = wordSet(normalize(quote));
  if (wanted.size < 2) return null;
  const search = (pool) => {
    let best = null;
    for (const s of pool) {
      for (const line of s.lines ?? linesOf(s.text)) {
        const have = wordSet(line);
        let shared = 0;
        for (const w of wanted) if (have.has(w)) shared += 1;
        const score = shared / wanted.size;
        if (shared >= 2 && (!best || score > best.score || (score === best.score && line.length < best.line.length))) best = { score, source: s.id, label: s.label, line };
      }
    }
    return best && best.score >= 0.4 ? { source: best.source, label: best.label, line: best.line } : null;
  };
  const named = sourceId ? sources.filter((s) => s.id === sourceId) : [];
  return (named.length ? search(named) : null) ?? search(sources);
}

/**
 * Sources are every text the reply may lean on. `requestWords` are the other words the person reads in the request
 * (its title, its fields, every part of its card). A passage in quotation marks in the reply's sentence may come from
 * them, because it is the request's own wording; a listed quote may not, so they are marked `textOnly` (EVID-02h).
 * @param {{request?: string, attachments?: {name: string, text: string}[], references?: {name: string, text: string}[], requestWords?: string[]}} parts
 * @returns {{id: string, label: string, text: string, textOnly?: boolean}[]}
 */
export function buildSources({ request = "", attachments = [], references = [], requestWords = [] } = {}) {
  return [
    { id: "request", label: "the request", text: normalize(request), lines: linesOf(request) },
    ...requestWords.map(String).filter((w) => w.trim()).map((w) => ({ id: "request", label: "the request", text: normalize(w), lines: linesOf(w), textOnly: true })),
    ...attachments.map((a) => ({ id: `attachment:${a.name}`, label: `attachment ${a.name}`, text: normalize(a.text), lines: linesOf(a.text) })),
    ...references.map((r) => ({ id: `reference:${r.name}`, label: `reference ${r.name}`, text: normalize(r.text), lines: linesOf(r.text) })),
  ];
}

/**
 * Check every evidence item of a reply.
 * @param {{kind: "quote" | "link", source?: string, text: string}[]} evidence
 * @param {{id: string, label: string, text: string}[]} sources from buildSources
 * @returns {{items: object[], okCount: number, badCount: number, canComplete: boolean}}
 */
export function verifyEvidence(evidence, everySource) {
  const sources = (everySource ?? []).filter((s) => !s.textOnly);
  const list = Array.isArray(evidence) ? evidence : [];
  const items = list.map((raw) => {
    const item = { kind: raw?.kind, source: raw?.source ?? null, text: String(raw?.text ?? "") };
    const needle = normalize(item.text);
    if (item.kind !== "quote" && item.kind !== "link") return { ...item, ok: false, reason: "unknown_kind" };
    if (!needle) return { ...item, ok: false, reason: "empty" };
    const pool = item.source ? sources.filter((s) => s.id === item.source) : sources;
    if (item.source && pool.length === 0) return { ...item, ok: false, reason: "unknown_source" };
    if (item.kind === "quote") {
      if (needle.length < MIN_QUOTE_CHARS && needle.split(" ").length < 3) return { ...item, ok: false, reason: "too_short" };
      const hit = pool.find((s) => s.text.includes(needle));
      return hit ? { ...item, ok: true, source: hit.id } : { ...item, ok: false, reason: "not_in_source", closest: closestLine(item.text, sources, item.source) };
    }
    const hit = pool.find((s) => (s.text.match(URL_RE) ?? []).some((u) => u.replace(/[.,;]+$/, "") === needle));
    return hit ? { ...item, ok: true, source: hit.id } : { ...item, ok: false, reason: "not_in_source" };
  });
  const okCount = items.filter((i) => i.ok).length;
  const badCount = items.length - okCount;
  return { items, okCount, badCount, canComplete: items.length > 0 && badCount === 0 };
}

// ---- passages in quotation marks in the reply's own sentence (EVID-02h) ------------------------------------------

// The marks a reader takes for "these are someone's words". A straight mark needs a word edge on its outside, so an
// apostrophe or an inch mark (a 5" pipe) is not read as one. Single quotes are left alone for the same reason.
const QUOTE_PAIRS = [
  /(?<![\p{L}\p{N}])"([^"]{1,800}?)"(?![\p{L}\p{N}])/gu,
  /\u201c([^\u201c\u201d]{1,800}?)\u201d/gu,
  /\u201e([^\u201c\u201d\u201e]{1,800}?)[\u201c\u201d]/gu,
  /\u00ab([^\u00ab\u00bb]{1,800}?)\u00bb/gu,
  /\u300c([^\u300c\u300d]{1,800}?)\u300d/gu,
  /\u300e([^\u300e\u300f]{1,800}?)\u300f/gu,
];

/**
 * The passages a text puts in quotation marks.
 * @returns {{raw: string, inner: string, start: number, end: number}[]} in reading order, not overlapping
 */
export function quotedPassages(text) {
  const source = String(text ?? "");
  const found = [];
  for (const re of QUOTE_PAIRS) for (const m of source.matchAll(re)) found.push({ raw: m[0], inner: m[1], start: m.index, end: m.index + m[0].length });
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const f of found) {
    if (kept.length && f.start < kept[kept.length - 1].end) continue;
    kept.push(f);
  }
  return kept;
}

// NFKC turns a real ellipsis into three dots, so these two are all there is to cut a quotation at.
const ELLIPSIS = /\s*(?:\[\s*\.{3}\s*\]|\.{3})\s*/;
const EDGE = /^[\s.,;:!?'"()[\]-]+|[\s.,;:!?'"()[\]-]+$/g;

/**
 * What a passage in quotation marks claims: its pieces between ellipses, tidied as the sources are, without the
 * punctuation that sits against the marks (a full stop inside the closing mark is style, not part of the words), and
 * without pieces too short to prove anything, which are labels ("Harbor Hall"), not someone's words.
 */
const claimsOf = (inner) =>
  normalize(inner).split(ELLIPSIS).map((piece) => piece.replace(EDGE, "")).filter((piece) => piece.length >= MIN_QUOTE_CHARS || piece.split(" ").length >= 3);

/**
 * Check every passage in quotation marks in a reply's text against what the reply may lean on, with the request's
 * own title and card counted as the request. A listed quote being true does not make a passage in the sentence true.
 * @param {string} text
 * @param {{id: string, label: string, text: string, lines?: string[]}[]} sources from buildSources
 * @returns {{items: {text: string, raw: string, ok: boolean, reason?: string, closest?: object | null}[], okCount: number, badCount: number}}
 */
export function verifyTextQuotes(text, sources = []) {
  const items = [];
  for (const q of quotedPassages(text)) {
    const pieces = claimsOf(q.inner);
    if (pieces.length === 0) continue;
    const missing = pieces.find((p) => !sources.some((s) => s.text.includes(p)));
    items.push(missing === undefined ? { text: q.inner.trim(), raw: q.raw, ok: true } : { text: q.inner.trim(), raw: q.raw, ok: false, reason: "not_in_source", closest: closestLine(missing, sources) });
  }
  const okCount = items.filter((i) => i.ok).length;
  return { items, okCount, badCount: items.length - okCount };
}

/** The words of a request besides its text that the person reads: its title, its fields and every part of its card. */
export function requestWordsOf(request) {
  const out = [];
  const walk = (value, depth = 0) => {
    if (depth > 6) return;
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) for (const v of value) walk(v, depth + 1);
    else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v, depth + 1);
  };
  walk(request?.title);
  walk(request?.fields);
  walk(request?.card);
  return out;
}

export const evidenceReasonText = {
  unknown_kind: "This is not a quote or a link.",
  empty: "This is empty.",
  unknown_source: "That source is not part of this request.",
  too_short: "Too short to prove anything.",
  not_in_source: "These words are not in the request or its attachments.",
};
