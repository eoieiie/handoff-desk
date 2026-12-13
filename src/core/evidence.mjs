// Evidence for a reply. A quote counts only when its words are in the request or an
// attached or reference text, once spaces, quote marks and dashes are tidied the same way on both sides (EVID-02). Without any evidence a
// reply cannot be released as done (EVID-01).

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

/**
 * Sources are every text the reply may lean on.
 * @param {{request?: string, attachments?: {name: string, text: string}[], references?: {name: string, text: string}[]}} parts
 * @returns {{id: string, label: string, text: string}[]}
 */
export function buildSources({ request = "", attachments = [], references = [] } = {}) {
  return [
    { id: "request", label: "the request", text: normalize(request) },
    ...attachments.map((a) => ({ id: `attachment:${a.name}`, label: `attachment ${a.name}`, text: normalize(a.text) })),
    ...references.map((r) => ({ id: `reference:${r.name}`, label: `reference ${r.name}`, text: normalize(r.text) })),
  ];
}

/**
 * Check every evidence item of a reply.
 * @param {{kind: "quote" | "link", source?: string, text: string}[]} evidence
 * @param {{id: string, label: string, text: string}[]} sources from buildSources
 * @returns {{items: object[], okCount: number, badCount: number, canComplete: boolean}}
 */
export function verifyEvidence(evidence, sources) {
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
      return hit ? { ...item, ok: true, source: hit.id } : { ...item, ok: false, reason: "not_in_source" };
    }
    const hit = pool.find((s) => (s.text.match(URL_RE) ?? []).some((u) => u.replace(/[.,;]+$/, "") === needle));
    return hit ? { ...item, ok: true, source: hit.id } : { ...item, ok: false, reason: "not_in_source" };
  });
  const okCount = items.filter((i) => i.ok).length;
  const badCount = items.length - okCount;
  return { items, okCount, badCount, canComplete: items.length > 0 && badCount === 0 };
}

export const evidenceReasonText = {
  unknown_kind: "This is not a quote or a link.",
  empty: "This is empty.",
  unknown_source: "That source is not part of this request.",
  too_short: "Too short to prove anything.",
  not_in_source: "These words are not in the request or its attachments.",
};
