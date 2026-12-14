// All the code checks on an agent's draft, in one place. None of them uses a model, so they
// give the same answer with a small model or a large one (ADR-4).
import { scan, describeFindings } from "./privacy.mjs";
import { findInnerVoice, findCompletionClaims } from "./words.mjs";
import { buildSources, verifyEvidence, verifyTextQuotes, requestWordsOf } from "./evidence.mjs";

/**
 * Private details in the quotes a reply carries. A quote travels back word for word, so it is read for personal
 * details and the owner's personal words like the sentence is, and so is the name of the source it says it comes
 * from (PRIV-03i). The finding says which quote and which part; it never repeats the text.
 */
function findInQuotes(evidence, privateWords) {
  const found = [];
  (Array.isArray(evidence) ? evidence : []).forEach((e, quote) => {
    for (const part of ["text", "source"]) {
      for (const f of describeFindings(scan(String(e?.[part] ?? ""), { privateWords }))) found.push({ ...f, quote, part });
    }
  });
  return found;
}

/**
 * @param {{text?: string, evidence?: object[], status?: string, sources: object[], privateWords?: string[]}} input
 * @returns {{privacy: object[], quotePrivacy: object[], inner: object[], claims: object[], evidence: object, textQuotes: object, locked: boolean, warnings: number, ok: boolean}}
 *   `locked` is a hard stop: agent-written text with no true evidence cannot be approved (EVID-01, EVID-02), and neither
 *   can text that puts words in quotation marks that are not in the request (EVID-02h).
 *   `warnings` are things the person may fix or send anyway with a written reason. `privacy` is in the sentence,
 *   `quotePrivacy` is in the quotes that go back with it.
 */
export function runChecks({ text = "", evidence = [], status = "accepted", sources = [], privateWords = [] }) {
  const body = String(text ?? "");
  const privacy = describeFindings(scan(body, { privateWords }));
  const quotePrivacy = findInQuotes(evidence, privateWords);
  const inner = findInnerVoice(body);
  const claims = findCompletionClaims(body, { status });
  const ev = verifyEvidence(evidence, sources);
  const textQuotes = verifyTextQuotes(body, sources);
  const hasAgentText = body.trim().length > 0;
  const locked = hasAgentText && (!ev.canComplete || textQuotes.badCount > 0);
  const warnings = privacy.length + quotePrivacy.length + inner.length + claims.length;
  return { privacy, quotePrivacy, inner, claims, evidence: ev, textQuotes, locked, warnings, ok: !locked && warnings === 0 };
}

/** Everything a quote may come from, for one request. */
export function sourcesFor(request, references = []) {
  return buildSources({ request: request?.text ?? "", attachments: request?.attachments ?? [], references, requestWords: requestWordsOf(request) });
}

/** One short line for a person: what the checks found. */
export function summarizeChecks(checks) {
  const parts = [];
  if (checks.locked) {
    const { badCount, items } = checks.evidence;
    if (items.length === 0) parts.push("no evidence yet");
    else if (badCount > 0) parts.push(items.length === 1 ? "the quote is not in the request" : badCount === 1 ? `1 of ${items.length} quotes is not in the request` : `${badCount} of ${items.length} quotes are not in the request`);
    const said = checks.textQuotes?.badCount ?? 0;
    if (said) parts.push(said === 1 ? "a quote in the text is not in the request" : `${said} quotes in the text are not in the request`);
  }
  if (checks.privacy.length) parts.push(`${checks.privacy.length} personal detail${checks.privacy.length > 1 ? "s" : ""}`);
  const inQuotes = checks.quotePrivacy?.length ?? 0;
  if (inQuotes) parts.push(`${inQuotes} personal detail${inQuotes > 1 ? "s" : ""} in a quote`);
  if (checks.inner.length) parts.push(`${checks.inner.length} line${checks.inner.length > 1 ? "s" : ""} that sound like the agent talking to itself`);
  if (checks.claims.length) parts.push(`${checks.claims.length} claim${checks.claims.length > 1 ? "s" : ""} that work is finished`);
  return parts.length ? parts.join("; ") : "all checks passed";
}
