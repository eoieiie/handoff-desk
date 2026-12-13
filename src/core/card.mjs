// The decision card. Every question a person gets, from any agent, has the same shape:
// the situation in one line, two to four choices with what each one changes, a
// recommendation with its reason, the date, and what stops if it is late (ASK-01).
// A card with a gap is never shown to the person; the agent that made it is asked again.

export const TAGS = Object.freeze({
  unclear_situation: "The situation is unclear",
  options_similar: "The choices look the same",
  weak_reason: "The reason is weak",
  missing_info: "Information is missing",
});

const SITUATION_MAX = 120;
const REASON_MAX = 160;
const CHANGES_MAX = 140;
const TITLE_MAX = 60;

const text = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * Check a card's shape.
 * @param {object} card
 * @returns {{ok: boolean, missing: string[], problems: string[]}} `missing` names the gaps to ask for
 */
export function validateCard(card) {
  const missing = [];
  const problems = [];
  const c = card && typeof card === "object" ? card : {};
  if (!text(c.situation)) missing.push("situation");
  else if (text(c.situation).length > SITUATION_MAX) problems.push(`situation is longer than ${SITUATION_MAX} characters`);
  const options = Array.isArray(c.options) ? c.options : [];
  if (options.length < 2) missing.push("options");
  else if (options.length > 4) problems.push("more than four choices");
  const ids = new Set();
  options.forEach((o, i) => {
    if (!text(o?.id)) problems.push(`choice ${i + 1} has no id`);
    else if (!/^[A-Za-z0-9_-]{1,24}$/.test(text(o.id))) problems.push(`choice ${i + 1} id must be a short code of letters, digits, - or _`);
    else if (ids.has(o.id)) problems.push(`choice id ${o.id} is used twice`);
    ids.add(o?.id);
    if (!text(o?.title)) problems.push(`choice ${i + 1} has no title`);
    else if (text(o.title).length > TITLE_MAX) problems.push(`choice ${i + 1} title is too long`);
    if (!text(o?.changes)) missing.push(`options[${i}].changes`);
    else if (text(o.changes).length > CHANGES_MAX) problems.push(`choice ${i + 1} changes is too long`);
  });
  const titles = options.map((o) => text(o?.title).toLowerCase());
  if (new Set(titles).size !== titles.length && options.length >= 2) problems.push("two choices have the same title");
  if (!text(c.recommendation?.option)) missing.push("recommendation");
  else if (!ids.has(c.recommendation.option)) problems.push("the recommendation points to a choice that does not exist");
  if (!text(c.recommendation?.why)) missing.push("recommendation.why");
  else if (text(c.recommendation.why).length > REASON_MAX) problems.push(`the reason is longer than ${REASON_MAX} characters`);
  if (!text(c.due) || Number.isNaN(Date.parse(c.due))) missing.push("due");
  if (!text(c.if_late)) missing.push("if_late");
  return { ok: missing.length === 0 && problems.length === 0, missing, problems };
}

/** What to tell the agent that made a card with gaps. */
export function describeGaps(check) {
  const parts = [];
  if (check.missing.length) parts.push(`Missing: ${check.missing.join(", ")}.`);
  if (check.problems.length) parts.push(`Fix: ${check.problems.join("; ")}.`);
  return parts.join(" ");
}

/**
 * Numbers for the decision card, from the activity log.
 * A card counts as decided in one go when the first card shown for an item was decided
 * without "I can't decide yet" before it (ASK-03).
 */
export function cardMetrics(entries) {
  const decided = entries.filter((e) => e.type === "card_decided");
  const undecided = entries.filter((e) => e.type === "card_undecided");
  const oneGo = decided.filter((e) => (e.data?.version ?? 1) === 1);
  const seconds = decided.map((e) => e.data?.elapsed_ms).filter((n) => Number.isFinite(n)).map((n) => n / 1000).sort((a, b) => a - b);
  const mid = Math.floor(seconds.length / 2);
  const median = seconds.length === 0 ? null : seconds.length % 2 ? seconds[mid] : (seconds[mid - 1] + seconds[mid]) / 2;
  return {
    decided: decided.length,
    one_go: oneGo.length,
    reasks: undecided.length,
    median_seconds: median === null ? null : Math.round(median * 10) / 10,
  };
}

/**
 * Rules the desk learns from the person's own answers (ASK-05): a tag chosen twice for cards
 * from the same agent adds a line the next cards of that agent must carry.
 * @param {{agent: string, tag: string}[]} history
 */
export function learnedRules(history) {
  const count = new Map();
  for (const { agent, tag } of history) {
    const key = `${agent}|${tag}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const lines = {
    missing_info: "Add a line that lists what was already checked.",
    unclear_situation: "Start with one plain sentence about what happened.",
    options_similar: "Say how the choices differ in cost, time or risk.",
    weak_reason: "Give the reason in terms of the person's own goal.",
  };
  const rules = [];
  for (const [key, n] of count) {
    if (n >= 2) {
      const [agent, tag] = key.split("|");
      rules.push({ agent, tag, line: lines[tag] ?? "Fill this part in more clearly." });
    }
  }
  return rules.sort((a, b) => (a.agent + a.tag < b.agent + b.tag ? -1 : 1));
}
