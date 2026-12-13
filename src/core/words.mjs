// Two plain-text checks on what an agent wrote: stray thinking-out-loud (META-01) and
// "it's done" claims while the work is not done (CLAIM-01). Code only, no model.

const META = [
  ["assistant-self", /\bas an? (?:ai|language model|assistant|llm)\b/i],
  ["assistant-self", /\bi(?:'m| am) (?:an? )?(?:ai|language model|llm)\b/i],
  ["no-access", /\bi (?:don't|do not|cannot|can't) (?:have access|browse|access the internet|see the (?:file|attachment|image))/i],
  ["thinking", /\blet me (?:think|check|see|look|draft|try|start|figure)\b/i],
  ["thinking", /\blet's (?:think|see|check|break this down)\b/i],
  ["thinking", /(?:^|\n)\s*(?:thought|thinking|reasoning|analysis|scratchpad|plan)\s*:/i],
  ["thinking", /<\/?(?:think|thinking|scratchpad|reasoning)>/i],
  ["about-the-asker", /\bthe (?:user|requester|requestor|sender|owner) (?:wants|asked|asks|said|says|is asking|needs|would like|requested|probably|seems)\b/i],
  ["narration", /\bi (?:will|'ll) now (?:write|draft|provide|summari[sz]e|check|compose)\b/i],
  ["narration", /(?:^|\n)\s*(?:sure|certainly|of course|absolutely|great question)[!,.]/i],
  ["narration", /\bhere(?:'s| is) (?:the|a|my) (?:draft|result|reply|answer|summary|response)\b/i],
  ["narration", /\bbased on the (?:above|provided|given) (?:information|text|request)\b/i],
  ["placeholder", /\b(?:TODO|TBD|FIXME)\b/],
  ["placeholder", /\[(?:insert|your|name|placeholder|date)[^\]]{0,30}\]/i],
  ["placeholder", /\blorem ipsum\b/i],
  ["placeholder", /\{\{[^}]{1,40}\}\}/],
];

/**
 * Find sentences that sound like the agent talking to itself instead of to the reader.
 * @returns {{rule: string, text: string, start: number, end: number}[]}
 */
export function findInnerVoice(text) {
  const source = String(text ?? "");
  const found = [];
  for (const [rule, re] of META) {
    const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (const m of source.matchAll(global)) {
      const start = m.index + (m[0].startsWith("\n") ? 1 : 0);
      found.push({ rule, text: m[0].trim(), start, end: m.index + m[0].length });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

const DONE_WORDS = "completed|finished|sent|submitted|paid|booked|signed|published|filed|approved|deployed|delivered|shipped|done|resolved|confirmed|transferred";
const CLAIMS = [
  new RegExp(`\\b(?:i|we)(?:'ve| have)?\\s+(?:just\\s+|already\\s+|now\\s+|successfully\\s+)?(?:${DONE_WORDS})\\b`, "gi"),
  new RegExp(`\\b(?:has|have|was|were|is|are)\\s+(?:now\\s+|already\\s+|successfully\\s+)?(?:been\\s+)?(?:${DONE_WORDS})\\b`, "gi"),
  /\b(?:all done|task complete(?:d)?|work complete(?:d)?|successfully (?:sent|submitted|completed|delivered))\b/gi,
  /\bdone!/gi,
];
const BEFORE_WORDS = /\b(?:not|never|until|once|if|unless|whether)\b|n't\b/i;
const DONE_YET = /\bnot (?:done|finished|complete|completed) yet\b/i;

/**
 * Find claims that the work is finished, in a text of an item that is not done.
 * @param {string} text
 * @param {{status?: string}} [options] a text of a "done" item has no claims to catch
 */
export function findCompletionClaims(text, { status = "new" } = {}) {
  if (status === "done") return [];
  const source = String(text ?? "");
  const found = [];
  for (const re of CLAIMS) {
    for (const m of source.matchAll(re)) {
      const sentenceStart = Math.max(source.lastIndexOf(".", m.index - 1), source.lastIndexOf("!", m.index - 1), source.lastIndexOf("?", m.index - 1), source.lastIndexOf("\n", m.index - 1)) + 1;
      if (BEFORE_WORDS.test(source.slice(sentenceStart, m.index))) continue;
      found.push({ text: m[0], start: m.index, end: m.index + m[0].length });
    }
  }
  const unique = [];
  for (const f of found.sort((x, y) => x.start - y.start)) {
    const last = unique[unique.length - 1];
    if (last && f.start < last.end) continue;
    if (DONE_YET.test(source.slice(Math.max(0, f.start - 16), f.end + 16))) continue;
    unique.push(f);
  }
  return unique;
}

/** The wording a desk may use before the work is done. */
export function receivedSentence(ownerName) {
  return `Received for ${ownerName}'s review. Not done yet.`;
}
