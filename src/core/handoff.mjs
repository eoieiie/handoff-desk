// Building and checking what travels between desks: a request (a decision card with its
// material) and a reply. prepareHandoff() is what a desk's public intake agent calls. It is
// code, not a model: a card with gaps is not passed on, private details stop it, and a due
// time before the owner's next review is raised with the caller (ASK-04, PRIV-03, RVW-07).
import { validateCard, describeGaps } from "./card.mjs";
import { scan, describeFindings } from "./privacy.mjs";
import { encodeHandoff } from "./link.mjs";
import { nextReview, reviewFor, dueBeforeReview, DEFAULT_REVIEW } from "./review.mjs";
import { receivedSentence } from "./words.mjs";

export const LIMITS = Object.freeze({ title: 140, text: 20000, attachmentText: 20000, attachments: 5 });

export function newId(prefix, rng = Math.random) {
  let s = "";
  while (s.length < 10) s += Math.floor(rng() * 36).toString(36);
  return `${prefix}_${s}`;
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const isOrigin = (v) => /^https?:\/\/[^\s/]+$/.test(str(v));

const FILE_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,40}$/i;

/** The sizes and shapes a request keeps to. The intake and the desk that receives the request read the same list. */
function sizeProblems({ title, text, attachments, strictType = false }) {
  const problems = [];
  if (str(title).length > LIMITS.title) problems.push(`title is longer than ${LIMITS.title} characters`);
  if (str(text).length > LIMITS.text) problems.push(`text is longer than ${LIMITS.text} characters`);
  if (attachments.length > LIMITS.attachments) problems.push(`more than ${LIMITS.attachments} attachments`);
  if (attachments.some((x) => !str(x?.name) || typeof x?.text !== "string" || x.text.length > LIMITS.attachmentText)) problems.push("an attachment has no name or is too long");
  if (attachments.some((x) => (strictType || x?.mime !== undefined) && !FILE_TYPE.test(str(x?.mime)))) problems.push("an attachment's type is not a file type such as text/plain");
  return problems;
}

/**
 * Every string a request carries: each value, and the name of each part. The privacy check reads all of it, so
 * no part that travels can hold what the check looks for and go unread.
 */
export function everyString(value, out = [], depth = 0) {
  if (depth > 8) throw new RangeError("nested too deeply");
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) everyString(v, out, depth + 1);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { out.push(k); everyString(v, out, depth + 1); }
  return out;
}

/** The sentence an intake agent says about when the owner will look at it. */
export function reviewSentence(owner, review, when) {
  const r = { ...DEFAULT_REVIEW, ...review };
  const base = `${owner} reviews once a day at ${r.time} (${r.tz}).`;
  return `${base} ${when.tomorrow ? `Sent after ${r.cutoff}, so it is in tomorrow's review.` : "It is in tonight's review."}`;
}

/**
 * @param {object} args what the calling agent gives: from_name, from_desk_id, from_desk, title, text,
 *   done_when, deliverable?, card, attachments?, due_choice?
 * @param {{owner: {name: string, id: string, origin: string}, review: object, require?: string[]}} intake the owner's public rules
 * @param {{now: Date, rng?: () => number}} env
 */
export async function prepareHandoff(args, intake, { now, rng = Math.random }) {
  const a = args ?? {};
  const missing = [];
  for (const key of ["from_name", "from_desk_id", "title", "text"]) if (!str(a[key])) missing.push(key);
  if (!isOrigin(a.from_desk)) missing.push("from_desk");
  for (const key of intake.require ?? ["done_when"]) if (!str(a[key]) && !str(a.card?.[key])) missing.push(key);
  const attachments = Array.isArray(a.attachments) ? a.attachments : [];
  const cardCheck = validateCard(a.card);
  for (const m of cardCheck.missing) missing.push(`card.${m}`);
  const problems = [...cardCheck.problems, ...sizeProblems({ title: a.title, text: a.text, attachments })];
  if (missing.length || problems.length) {
    return { ok: false, reason: "incomplete", missing, problems, ask: describeGaps({ missing, problems }) + " Ask the sender for these, then call again with the whole request." };
  }

  // Everything that will travel, built first, so the check reads exactly what a person will receive.
  const body = {
    from: { name: str(a.from_name), desk_id: str(a.from_desk_id), desk: str(a.from_desk) },
    to: { name: intake.owner.name, desk_id: intake.owner.id, desk: intake.owner.origin },
    title: str(a.title), text: a.text,
    fields: { deliverable: str(a.deliverable), done_when: str(a.done_when) || str(a.card.done_when), due: a.card.due, if_late: str(a.card.if_late), before_review: false },
    card: {
      situation: str(a.card.situation),
      options: a.card.options.map((o) => ({ id: str(o.id), title: str(o.title), changes: str(o.changes) })),
      recommendation: { option: str(a.card.recommendation.option), why: str(a.card.recommendation.why) },
      due: a.card.due, if_late: str(a.card.if_late),
    },
    attachments: attachments.map((x) => ({ name: str(x.name), mime: str(x.mime) || "text/plain", text: x.text })),
  };
  const found = scan(everyString(body).join("\n"));
  if (found.length) {
    return { ok: false, reason: "private", findings: describeFindings(found).map(({ kind, label }) => ({ kind, label })), ask: "The request holds personal details. Remove them from the request and call again; do not repeat them in your answer." };
  }

  const received = now;
  const when = reviewFor(received, intake.review);
  let flagged = false;
  if (dueBeforeReview(a.card.due, received, intake.review)) {
    if (a.due_choice === "flag") flagged = true;
    else {
      return {
        ok: false, reason: "due_before_review", next_review_at: when.at.toISOString(),
        ask: `The due time is before ${intake.owner.name}'s next review (${when.at.toISOString()}). Either call again with due_choice "flag" to mark it "due before review", or set card.due after that time and call again.`,
      };
    }
  }

  const id = newId("r", rng);
  const payload = { v: 1, type: "request", id, created: received.toISOString(), ...body, fields: { ...body.fields, before_review: flagged } };
  const { hash, fingerprint, length } = await encodeHandoff(payload);
  const sentence = reviewSentence(intake.owner.name, intake.review, when);
  return {
    ok: true, payload, hash, link: `${intake.owner.origin}/${hash}`, fingerprint, length,
    receipt: {
      ok: true, status: "ready_for_sender_approval", handoff_id: id, fingerprint: fingerprint.slice(0, 8), characters: length,
      review: { at: when.at.toISOString(), tomorrow: when.tomorrow, due_before_review: flagged, text: sentence },
      next_step: "The sender's person approves it on their own desk before anything leaves. Do not say it was sent.",
      note: receivedSentence(intake.owner.name),
    },
  };
}

/**
 * The intake's rules, made again on the desk where a request arrives (HAND-07). A link or a file can be made by
 * anything, not only by an intake agent, so this desk holds it to the same full card, the same sizes and the same
 * privacy rule before it saves a single line. A request that fails is not added, and the message names the gaps
 * without repeating what was private.
 * @param {object} p the request as it came in a link or a file
 * @returns {{ok: true} | {ok: false, reason: "incomplete" | "private", message: string, missing?: string[], problems?: string[], findings?: object[]}}
 */
export function checkReceivedRequest(p) {
  // A name is repeated only when it is short and holds nothing the check would stop.
  const given = str(p?.from?.name);
  const asker = given && given.length <= 60 && !scan(given).length ? given : "the sender";
  const missing = [];
  for (const [label, value] of [["title", p?.title], ["text", p?.text], ["from.name", p?.from?.name], ["from.desk_id", p?.from?.desk_id]]) if (!str(value)) missing.push(label);
  if (!/^[\w-]{1,40}$/.test(str(p?.id))) missing.push("id");
  if (!isOrigin(p?.from?.desk)) missing.push("from.desk");
  if (!str(p?.fields?.done_when) && !str(p?.card?.done_when)) missing.push("done_when");
  const attachments = Array.isArray(p?.attachments) ? p.attachments : [];
  const cardCheck = validateCard(p?.card);
  for (const m of cardCheck.missing) missing.push(`card.${m}`);
  const problems = [...cardCheck.problems, ...sizeProblems({ title: p?.title, text: p?.text, attachments, strictType: true })];
  let words = "";
  try { words = everyString(p).join("\n"); } catch { problems.push("the request is nested too deeply"); }
  if (missing.length || problems.length) {
    return { ok: false, reason: "incomplete", missing, problems, message: `This request was not added. ${describeGaps({ missing, problems })} Ask ${asker} to send it again with the whole card.` };
  }
  const found = scan(words);
  if (found.length) {
    const labels = [...new Set(found.map((f) => f.label))];
    return { ok: false, reason: "private", findings: describeFindings(found).map(({ kind, label }) => ({ kind, label })), message: `This request was not added: it holds ${labels.join(", ")}. Ask ${asker} to take it out and send it again.` };
  }
  return { ok: true };
}

/** Quotes a reply may carry. A card has a few choices, so a long list is not a reply made by a person's desk. */
export const MAX_REPLY_QUOTES = 20;

/**
 * The sizes a reply keeps to when it arrives, the same ones a request keeps to (LINK-04). A reply that is longer is
 * not added, and the message says so without repeating any of it.
 * @returns {{ok: true} | {ok: false, reason: "too_big", message: string, problems: string[]}}
 */
export function checkReceivedReply(p) {
  const problems = [];
  for (const k of ["result", "note", "reason"]) if (typeof p?.[k] === "string" && p[k].length > LIMITS.text) problems.push(`${k} is longer than ${LIMITS.text} characters`);
  const evidence = Array.isArray(p?.evidence) ? p.evidence : [];
  if (evidence.length > MAX_REPLY_QUOTES) problems.push(`more than ${MAX_REPLY_QUOTES} quotes`);
  if (evidence.some((e) => String(e?.text ?? "").length > LIMITS.attachmentText || String(e?.source ?? "").length > 200)) problems.push("a quote or its source is too long");
  try { everyString(p); } catch { problems.push("the reply is nested too deeply"); }
  return problems.length ? { ok: false, reason: "too_big", problems, message: `This reply was not added: ${problems.join("; ")}. Ask the sender to send a shorter one.` } : { ok: true };
}

/** The reply that goes back with a person's choice. */
export function buildReply({ item, owner, status, choice = null, note = "", result = "", evidence = [], reason = "", created, rng }) {
  const req = item.request;
  return {
    v: 1, type: "reply", id: newId("p", rng), reply_to: req.id, request_fp: item.req_fp, created,
    from: { name: owner.name, desk_id: owner.id, desk: owner.origin },
    to: { name: req.from.name, desk_id: req.from.desk_id, desk: req.from.desk },
    status, choice, note, result,
    evidence: evidence.map((e) => ({ kind: e.kind, source: e.source ?? null, text: e.text })),
    reason,
  };
}

export { nextReview };
