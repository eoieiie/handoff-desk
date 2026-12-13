// All the code checks on an agent's draft, in one place. None of them uses a model, so they
// give the same answer with a small model or a large one (ADR-4).
import { scan, describeFindings } from "./privacy.mjs";
import { findInnerVoice, findCompletionClaims } from "./words.mjs";
import { buildSources, verifyEvidence } from "./evidence.mjs";

/**
 * @param {{text?: string, evidence?: object[], status?: string, sources: object[], privateWords?: string[]}} input
 * @returns {{privacy: object[], inner: object[], claims: object[], evidence: object, locked: boolean, warnings: number, ok: boolean}}
 *   `locked` is a hard stop: agent-written text with no true evidence cannot be approved (EVID-01, EVID-02).
 *   `warnings` are things the person may fix or send anyway with a written reason.
 */
export function runChecks({ text = "", evidence = [], status = "accepted", sources = [], privateWords = [] }) {
  const body = String(text ?? "");
  const privacy = describeFindings(scan(body, { privateWords }));
  const inner = findInnerVoice(body);
  const claims = findCompletionClaims(body, { status });
  const ev = verifyEvidence(evidence, sources);
  const hasAgentText = body.trim().length > 0;
  const locked = hasAgentText && !ev.canComplete;
  const warnings = privacy.length + inner.length + claims.length;
  return { privacy, inner, claims, evidence: ev, locked, warnings, ok: !locked && warnings === 0 };
}

/** Everything a quote may come from, for one request. */
export function sourcesFor(request, references = []) {
  return buildSources({ request: request?.text ?? "", attachments: request?.attachments ?? [], references });
}

/** One short line for a person: what the checks found. */
export function summarizeChecks(checks) {
  const parts = [];
  if (checks.locked) {
    const { badCount, items } = checks.evidence;
    parts.push(items.length === 0 ? "no evidence yet" : items.length === 1 ? "the quote is not in the request" : badCount === 1 ? `1 of ${items.length} quotes is not in the request` : `${badCount} of ${items.length} quotes are not in the request`);
  }
  if (checks.privacy.length) parts.push(`${checks.privacy.length} personal detail${checks.privacy.length > 1 ? "s" : ""}`);
  if (checks.inner.length) parts.push(`${checks.inner.length} line${checks.inner.length > 1 ? "s" : ""} that sound like the agent talking to itself`);
  if (checks.claims.length) parts.push(`${checks.claims.length} claim${checks.claims.length > 1 ? "s" : ""} that work is finished`);
  return parts.length ? parts.join("; ") : "all checks passed";
}
