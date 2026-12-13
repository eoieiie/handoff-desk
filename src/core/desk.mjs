// A desk: one person's inbox for work that agents hand over, and the outbox for work they
// hand to others. Every rule that matters is code here, so it holds with any model:
//   - only a person can accept, approve, decline or release (APPR-01, GATE-02);
//   - nothing leaves, no link and no file, before a person approves it (GATE-01, APPR-04);
//   - an approval belongs to the exact text that was approved; a change voids it (APPR-02);
//   - agent-written text without true evidence cannot be approved (EVID-01, EVID-02);
//   - every change is a line in a hash-chained log (LEDG-01), and undo adds a line (LEDG-02).
import { fingerprint, canonicalize } from "./canon.mjs";
import { decodeHandoff, encodeHandoff, toHandoffFile, fromHandoffFile, describeLinkFailure } from "./link.mjs";
import { makeEntry, verifyChain } from "./ledger.mjs";
import { scan } from "./privacy.mjs";
import { runChecks, sourcesFor } from "./checks.mjs";
import { validateCard, describeGaps, TAGS, cardMetrics, learnedRules } from "./card.mjs";
import { planReview, estimateMinutes, calibrationFactor, DEFAULT_REVIEW } from "./review.mjs";
import { buildReply } from "./handoff.mjs";
import { verifyEvidence } from "./evidence.mjs";

export class GateError extends Error {
  constructor(message) {
    super(message);
    this.name = "GateError";
  }
}

const SYSTEM = Object.freeze({ kind: "system", name: "desk" });
const str = (v) => (typeof v === "string" ? v.trim() : "");
const fp8 = (fp) => fp.slice(0, 8);

export const defaultSettings = (owner) => ({
  review: { ...DEFAULT_REVIEW, tz: owner.tz ?? DEFAULT_REVIEW.tz },
  private_words: [],
  references: [],
});

const VIEW_NEEDS = {
  missing_info: (x) => Array.isArray(x.already_checked) && x.already_checked.some((s) => str(s)),
  unclear_situation: (x) => str(x.situation_plain) !== "" && str(x.situation_plain).length <= 120,
  options_similar: (x, card) => card.options.every((o) => str(x.differences?.[o.id])),
  weak_reason: (x) => str(x.reason_for_you) !== "",
};

export class Desk {
  /**
   * @param {{store: object, owner: {name: string, id: string, origin: string, tz?: string}, now?: () => Date, rng?: () => number}} options
   */
  constructor({ store, owner, now = () => new Date(), rng = Math.random }) {
    this.store = store;
    this.owner = owner;
    this.now = now;
    this.rng = rng;
    this.settings = null;
    this._last = null;
    this._tail = Promise.resolve();
  }

  async init() {
    this.settings = (await this.store.get("settings", "main")) ?? defaultSettings(this.owner);
    const log = await this.store.list("ledger");
    this._last = log.length ? log[log.length - 1] : null;
    return this;
  }

  _serial(fn) {
    const run = this._tail.then(fn, fn);
    this._tail = run.then(() => {}, () => {});
    return run;
  }

  async _log(type, item, data = {}, actor = SYSTEM) {
    const entry = await makeEntry(this._last, { at: this.now().toISOString(), actor, type, item: item ? (item.id ?? item) : null, data });
    await this.store.put("ledger", String(entry.seq).padStart(8, "0"), entry);
    this._last = entry;
    return entry;
  }

  _human(actor, what) {
    if (!actor || actor.kind !== "human") throw new GateError(`Only a person can ${what}.`);
  }

  async _get(id) {
    const item = await this.store.get("items", id);
    if (!item) throw new GateError(`There is no item ${id}.`);
    return item;
  }

  _save(item) {
    return this.store.put("items", item.id, item);
  }

  _words() {
    return this.settings.private_words ?? [];
  }

  _sources(item) {
    return sourcesFor(item.request, this.settings.references ?? []);
  }

  _checks(item, draft = item.draft) {
    return runChecks({ text: draft?.text ?? "", evidence: draft?.evidence ?? [], status: item.status === "done" ? "done" : "accepted", sources: this._sources(item), privateWords: this._words() });
  }

  // ---- reading ---------------------------------------------------------------------------

  async listItems() {
    return (await this.store.list("items")).sort((a, b) => (a.received_at < b.received_at ? 1 : a.received_at > b.received_at ? -1 : a.id < b.id ? -1 : 1));
  }

  async getItem(id) {
    return this.store.get("items", id);
  }

  async ledger() {
    return this.store.list("ledger");
  }

  async verifyLedger() {
    return verifyChain(await this.ledger());
  }

  async metrics() {
    const log = await this.ledger();
    const m = cardMetrics(log);
    const items = await this.listItems();
    const count = (status, dir) => items.filter((i) => i.status === status && (!dir || i.dir === dir)).length;
    return { ...m, new: count("new", "in"), accepted: count("accepted", "in"), done: items.filter((i) => i.status === "done").length, waiting_approval: count("staged", "out") + count("approved") };
  }

  async plan() {
    const items = (await this.listItems()).filter((i) => i.dir === "in" && (i.status === "new" || i.status === "accepted"));
    const log = await this.ledger();
    const factor = calibrationFactor(log.filter((e) => e.type === "card_decided" && e.data?.estimate > 0 && e.data?.elapsed_ms > 0).map((e) => ({ estimate: e.data.estimate, measured: e.data.elapsed_ms / 60000 })));
    const cards = items.map((i) => ({
      id: i.id, sender: i.request.from.name, material: i.request.attachments.map((a) => `${a.name}:${a.text.length}`).join(",") || i.id,
      due: i.request.card?.due ?? null, received_at: i.received_at,
      minutes: estimateMinutes({ requestItems: i.request.card?.options?.length ?? 1, resultChars: i.draft?.text?.length ?? 0, flags: i.draft ? this._checks(i).warnings : 0, attachments: i.request.attachments.length }),
    }));
    return { ...planReview(cards, this.now(), this.settings.review, factor), factor };
  }

  async learned() {
    const log = await this.ledger();
    return learnedRules(log.filter((e) => e.type === "card_undecided").map((e) => ({ agent: e.data.agent ?? "verifier", tag: e.data.tag })));
  }

  // ---- opening links -----------------------------------------------------------------------

  async openLink(input) {
    const r = await decodeHandoff(input);
    if (!r.ok) return { ...r, message: describeLinkFailure(r) };
    const p = r.payload;
    if (p?.v !== 1) return { ok: false, reason: "format", message: describeLinkFailure({ reason: "format" }) };
    return p.type === "request" ? this._receiveRequest(p, r.fingerprint) : p.type === "reply" ? this._receiveReply(p, r.fingerprint) : { ok: false, reason: "format", message: describeLinkFailure({ reason: "format" }) };
  }

  async openFile(text) {
    const r = await fromHandoffFile(text);
    if (!r.ok) return { ...r, message: describeLinkFailure(r) };
    const { hash } = await encodeHandoff(r.payload);
    return this.openLink(hash);
  }

  async _receiveRequest(p, fp) {
    const shaped = typeof p.id === "string" && p.id && p.from?.desk_id && p.to?.desk_id && typeof p.text === "string" && Array.isArray(p.attachments) && p.card;
    if (!shaped) return { ok: false, reason: "format", message: "This request is missing parts and was not added." };
    if (p.to.desk_id !== this.owner.id) return { ok: false, reason: "wrong_desk", message: `This request is for ${p.to.name}'s desk, not this one.` };
    const existing = await this.store.get("items", p.id);
    if (existing) return existing.req_fp === fp ? { ok: true, duplicate: true, item: existing } : { ok: false, reason: "id_conflict", message: "A different request with the same number is already here." };
    const all = [p.title, p.text, ...p.attachments.map((a) => a.text)].join("\n");
    const item = {
      id: p.id, dir: "in", status: "new", request: p, req_fp: fp, received_at: this.now().toISOString(),
      card_check: validateCard(p.card), flags: scan(all, { privateWords: this._words() }).map(({ kind, label }) => ({ kind, label })),
      view: { version: 1, pending_tag: null, extras: {} }, draft: null, approval: null, reply_out: null, reply_in: null, correction_of: null,
    };
    await this._save(item);
    await this._log("received", item, { fp: fp8(fp), from: p.from.name });
    return { ok: true, item };
  }

  async _receiveReply(p, fp) {
    const item = await this.store.get("items", p.reply_to);
    if (!item || item.dir !== "out") return { ok: false, reason: "unknown_request", message: "This reply is for a request this desk did not send." };
    if (p.request_fp !== item.req_fp) return { ok: false, reason: "mismatch", message: "This reply belongs to a different version of the request." };
    if (p.from?.desk_id !== item.request.to.desk_id) return { ok: false, reason: "wrong_sender", message: "This reply did not come from the desk that was asked." };
    if (!["sent", "done", "declined"].includes(item.status)) return { ok: false, reason: "not_sent", message: "That request has not been sent yet." };
    if (item.reply_in?.fp === fp) return { ok: true, duplicate: true, item };
    if (item.reply_in && p.supersedes !== item.reply_in.payload.id) return { ok: false, reason: "already_answered", message: "This request already has a reply." };
    let checks = null;
    let status = "declined";
    if (p.status === "done") {
      const sources = sourcesFor(item.request);
      const here = (p.evidence ?? []).filter((e) => !String(e.source ?? "").startsWith("reference:"));
      const there = (p.evidence ?? []).filter((e) => String(e.source ?? "").startsWith("reference:"));
      const verified = verifyEvidence(here, sources);
      const hasResult = str(p.result) !== "";
      const complete = !hasResult || (verified.badCount === 0 && verified.okCount + there.length > 0);
      checks = { evidence: verified, from_reference: there.length, complete };
      status = complete ? "done" : "sent";
    }
    item.reply_in = { payload: p, fp, checks, flagged: checks ? !checks.complete : false };
    item.status = status;
    await this._save(item);
    await this._log("opened_reply", item, { fp: fp8(fp), status: p.status, flagged: item.reply_in.flagged });
    return { ok: true, item, flagged: item.reply_in.flagged };
  }

  // ---- outgoing: a request prepared by an agent, approved by a person ------------------------

  async stageOutgoing({ payload, hash }, actor = { kind: "agent", name: "desk" }) {
    if (payload?.type !== "request" || payload.from?.desk_id !== this.owner.id) throw new GateError("This request was not made for this desk.");
    const { hash: own, fingerprint: fp } = await encodeHandoff(payload);
    if (hash && hash !== own) throw new GateError("The link does not match the request it should carry.");
    const existing = await this.store.get("items", payload.id);
    if (existing) return { ok: true, duplicate: true, item: existing };
    const found = scan([payload.title, payload.text, ...payload.attachments.map((a) => a.text)].join("\n"), { privateWords: this._words() });
    const item = {
      id: payload.id, dir: "out", status: "staged", request: payload, req_fp: fp, link_hash: own, received_at: this.now().toISOString(),
      privacy: found.map(({ kind, label }) => ({ kind, label })), approval: null, release: null, reply_in: null,
    };
    await this._save(item);
    await this._log("staged", item, { fp: fp8(fp), to: payload.to.name, by: actor.name }, actor);
    return { ok: true, item };
  }

  async approveOutgoing(id, actor, { override_reason = "" } = {}) {
    this._human(actor, "approve a request to send");
    const item = await this._get(id);
    if (item.dir !== "out" || item.status !== "staged") return { ok: false, reason: "not_waiting", message: "This request is not waiting for approval." };
    if (item.privacy.length && str(override_reason).length < 3) return { ok: false, reason: "warnings", message: "The request holds personal details. Edit it, or write why it should go anyway." };
    if (item.privacy.length) await this._log("override", item, { why: str(override_reason), kinds: item.privacy.map((f) => f.kind) }, actor);
    item.status = "approved";
    item.approval = { at: this.now().toISOString(), by: actor.name, fp: item.req_fp };
    await this._save(item);
    await this._log("approved", item, { fp: fp8(item.req_fp) }, actor);
    return { ok: true, item };
  }

  /** The link exists only after approval (GATE-01). */
  async getOutgoingLink(id) {
    const item = await this._get(id);
    if (item.dir !== "out" || !["approved", "sent", "done", "declined"].includes(item.status) || !item.approval) throw new GateError("Nothing can leave before a person approves it.");
    return { hash: item.link_hash, link: `${item.request.to.desk}/${item.link_hash}`, file: await toHandoffFile(item.request) };
  }

  async releaseOutgoing(id, actor, how = "link") {
    this._human(actor, "send a request");
    const item = await this._get(id);
    if (item.dir !== "out" || !["approved", "sent"].includes(item.status)) return { ok: false, reason: "not_approved", message: "Approve it first." };
    const out = await this.getOutgoingLink(id);
    if (item.status === "approved") {
      item.status = "sent";
      item.release = { at: this.now().toISOString(), how };
      await this._save(item);
      await this._log("link_released", item, { fp: fp8(item.req_fp), how }, actor);
    }
    return { ok: true, ...out };
  }

  async undoOutgoing(id, actor) {
    this._human(actor, "undo an approval");
    const item = await this._get(id);
    if (item.dir !== "out" || item.status !== "approved") return { ok: false, reason: "already_released", message: "It was already copied or saved. Send a correction instead." };
    item.status = "staged";
    item.approval = null;
    await this._save(item);
    await this._log("undone", item, { was: "approved" }, actor);
    return { ok: true, item };
  }

  // ---- incoming: accept, draft, decide ---------------------------------------------------------

  async accept(id, actor) {
    this._human(actor, "accept a request");
    const item = await this._get(id);
    if (item.dir !== "in" || item.status !== "new") return { ok: false, reason: "not_new", message: "Only a new request can be accepted." };
    item.status = "accepted";
    await this._save(item);
    await this._log("accepted", item, {}, actor);
    return { ok: true, item };
  }

  async openCard(id, actor) {
    this._human(actor, "open a decision card");
    const item = await this._get(id);
    await this._log("card_opened", item, { version: item.view?.version ?? 1 }, actor);
    return { ok: true };
  }

  async cantDecide(id, tag, actor, { agent = "verifier" } = {}) {
    this._human(actor, "say a card is unclear");
    if (!Object.hasOwn(TAGS, tag)) return { ok: false, reason: "tag", message: "Pick one of the reasons." };
    const item = await this._get(id);
    if (item.dir !== "in" || !["new", "accepted"].includes(item.status)) return { ok: false, reason: "not_open", message: "This card is no longer open." };
    await this._log("card_undecided", item, { tag, version: item.view.version, agent }, actor);
    item.view = { ...item.view, version: item.view.version + 1, pending_tag: tag };
    await this._save(item);
    return { ok: true, item, tag, rules: await this.learned() };
  }

  /** The agent remakes the card's view; the request itself stays as it came (TEXT-01). */
  async updateView(id, extras, actor = { kind: "agent", name: "verifier" }) {
    const item = await this._get(id);
    const tag = item.view.pending_tag;
    if (!tag) return { ok: false, reason: "nothing_pending" };
    if (!VIEW_NEEDS[tag](extras ?? {}, item.request.card)) return { ok: false, reason: "gap", missing: [tag], message: describeGaps({ missing: [`the part for "${TAGS[tag]}"`], problems: [] }) };
    item.view = { ...item.view, pending_tag: null, extras: { ...item.view.extras, ...extras } };
    await this._save(item);
    await this._log("card_remade", item, { tag, version: item.view.version, by: actor.name }, actor);
    return { ok: true, item };
  }

  async saveDraft(id, draft, actor = { kind: "agent", name: "worker" }, { retries = 0 } = {}) {
    const item = await this._get(id);
    if (item.dir !== "in" || !["accepted", "approved"].includes(item.status)) return { ok: false, reason: "not_accepted", message: "Accept the request before an agent drafts a reply." };
    const next = this._draftFrom(item, draft, actor, retries);
    if (item.status === "approved") await this._void(item, "the draft changed");
    item.draft = next;
    await this._save(item);
    const checks = this._checks(item);
    await this._log("draft_saved", item, { version: next.version, by: actor.name, locked: checks.locked, warnings: checks.warnings, retries }, actor);
    return { ok: true, item, checks };
  }

  async editDraft(id, patch, actor) {
    this._human(actor, "edit a draft");
    const item = await this._get(id);
    if (item.dir !== "in" || !["new", "accepted", "approved"].includes(item.status)) return { ok: false, reason: "not_open", message: "This request is closed." };
    const base = item.draft ?? { text: "", evidence: [] };
    const next = this._draftFrom(item, { ...base, ...patch }, actor, 0);
    if (item.status === "new") item.status = "accepted";
    if (item.status === "approved") await this._void(item, "the draft was edited");
    item.draft = next;
    await this._save(item);
    const checks = this._checks(item);
    await this._log("draft_edited", item, { version: next.version, locked: checks.locked, warnings: checks.warnings }, actor);
    return { ok: true, item, checks };
  }

  _draftFrom(item, draft, actor, retries) {
    return {
      text: String(draft.text ?? ""),
      evidence: Array.isArray(draft.evidence) ? draft.evidence.map((e) => ({ kind: e.kind, source: e.source ?? null, text: String(e.text ?? "") })) : [],
      recommendation: draft.recommendation ?? null,
      review_hint: str(draft.review_hint),
      coverage: Array.isArray(draft.coverage) ? draft.coverage : [],
      by: actor.kind, retries, version: (item.draft?.version ?? 0) + 1,
    };
  }

  async _void(item, why) {
    item.status = item.approval?.prev_status ?? "accepted";
    item.approval = null;
    item.reply_out = null;
    await this._log("approval_voided", item, { why });
  }

  /**
   * The person picks one of the card's choices. This is the approval: the reply is made from
   * exactly what the person saw, and it is not released until the person copies the link or
   * saves the file (APPR-01..04).
   */
  async chooseOption(id, optionId, actor, { note = "", override_reason = "", elapsed_ms = null } = {}) {
    this._human(actor, "decide on a card");
    const item = await this._get(id);
    if (item.dir !== "in" || !["new", "accepted"].includes(item.status)) return { ok: false, reason: "not_open", message: "This card is no longer open." };
    if (!item.request.card?.options?.some((o) => o.id === optionId)) return { ok: false, reason: "no_such_choice", message: "That is not one of the choices." };
    if (item.view.pending_tag) return { ok: false, reason: "view_pending", message: "Your agent is still remaking this card." };
    const checks = this._checks(item);
    if (checks.locked) return { ok: false, reason: "locked", message: "The draft has quotes that are not in the request, or no evidence. Fix it or take it out first.", checks };
    const noteFound = scan(note, { privateWords: this._words() });
    const warnings = checks.warnings + noteFound.length;
    if (warnings > 0 && str(override_reason).length < 3) return { ok: false, reason: "warnings", message: "Fix what the checks found, or write why it should go anyway.", checks };
    if (warnings > 0) await this._log("override", item, { why: str(override_reason), warnings }, actor);
    const verified = verifyEvidence(item.draft?.evidence ?? [], this._sources(item));
    const reply = buildReply({
      item, owner: this.owner, status: "done", choice: optionId, note: str(note), result: item.draft?.text ?? "",
      evidence: verified.items.filter((e) => e.ok), created: this.now().toISOString(), rng: this.rng,
    });
    if (item.correction_of) reply.supersedes = item.correction_of;
    const { hash, fingerprint: fp } = await encodeHandoff(reply);
    const estimate = estimateMinutes({ requestItems: item.request.card.options.length, resultChars: item.draft?.text?.length ?? 0, flags: warnings, attachments: item.request.attachments.length });
    await this._log("card_decided", item, { version: item.view.version, option: optionId, elapsed_ms, estimate }, actor);
    item.approval = { at: this.now().toISOString(), by: actor.name, option: optionId, prev_status: item.status, draft_fp: await this._bind(item, optionId, note), reply_fp: fp };
    item.reply_out = { payload: reply, hash, fp, released: false };
    item.status = "approved";
    await this._save(item);
    await this._log("approved", item, { fp: fp8(fp), option: optionId }, actor);
    return { ok: true, item, link: `${item.request.from.desk}/${hash}` };
  }

  _bind(item, optionId, note) {
    return fingerprint({ text: item.draft?.text ?? "", evidence: item.draft?.evidence ?? [], option: optionId, note: str(note) });
  }

  async decline(id, reason, actor) {
    this._human(actor, "decline a request");
    const item = await this._get(id);
    if (item.dir !== "in" || !["new", "accepted"].includes(item.status)) return { ok: false, reason: "not_open", message: "This request is closed." };
    if (str(reason).length < 3) return { ok: false, reason: "reason", message: "Write why, so the sender knows." };
    const found = scan(reason, { privateWords: this._words() });
    if (found.length) return { ok: false, reason: "warnings", message: "The reason holds personal details. Take them out." };
    const reply = buildReply({ item, owner: this.owner, status: "declined", reason: str(reason), created: this.now().toISOString(), rng: this.rng });
    if (item.correction_of) reply.supersedes = item.correction_of;
    const { hash, fingerprint: fp } = await encodeHandoff(reply);
    item.approval = { at: this.now().toISOString(), by: actor.name, option: null, prev_status: item.status, draft_fp: null, reply_fp: fp };
    item.reply_out = { payload: reply, hash, fp, released: false };
    item.status = "declined";
    await this._save(item);
    await this._log("declined", item, { fp: fp8(fp), reason: str(reason) }, actor);
    return { ok: true, item, link: `${item.request.from.desk}/${hash}` };
  }

  /** The reply's link exists only after approval (GATE-01). */
  async getReplyLink(id) {
    const item = await this._get(id);
    if (!item.reply_out || !item.approval || !["approved", "done", "declined"].includes(item.status)) throw new GateError("Nothing can leave before a person approves it.");
    return { hash: item.reply_out.hash, link: `${item.request.from.desk}/${item.reply_out.hash}`, file: await toHandoffFile(item.reply_out.payload) };
  }

  async releaseReply(id, actor, how = "link") {
    this._human(actor, "send a reply");
    const item = await this._get(id);
    if (!item.reply_out || !["approved", "done", "declined"].includes(item.status)) return { ok: false, reason: "not_approved", message: "Approve it first." };
    if (item.approval.option !== null && item.approval.draft_fp !== (await this._bind(item, item.approval.option, item.reply_out.payload.note))) {
      await this._void(item, "the draft no longer matches what was approved");
      await this._save(item);
      return { ok: false, reason: "voided", message: "The text changed after approval, so the approval no longer applies." };
    }
    const out = await this.getReplyLink(id);
    if (!item.reply_out.released) {
      item.reply_out.released = true;
      if (item.status === "approved") item.status = "done";
      await this._save(item);
      await this._log("link_released", item, { fp: fp8(item.reply_out.fp), how }, actor);
    }
    return { ok: true, ...out };
  }

  async undoReply(id, actor) {
    this._human(actor, "undo an approval");
    const item = await this._get(id);
    if (!item.reply_out || item.reply_out.released || !["approved", "declined"].includes(item.status)) return { ok: false, reason: "already_released", message: "It was already copied or saved. Send a correction instead." };
    item.status = item.approval.prev_status;
    item.approval = null;
    item.reply_out = null;
    await this._save(item);
    await this._log("undone", item, { was: "approved" }, actor);
    return { ok: true, item };
  }

  /** After release only a correction is possible; the first reply stays in the log. */
  async startCorrection(id, actor) {
    this._human(actor, "send a correction");
    const item = await this._get(id);
    if (!item.reply_out?.released) return { ok: false, reason: "not_released", message: "Nothing was sent yet, so use Undo." };
    item.correction_of = item.reply_out.payload.id;
    item.status = "accepted";
    item.approval = null;
    item.reply_out = null;
    await this._save(item);
    await this._log("correction_started", item, { replaces: item.correction_of }, actor);
    return { ok: true, item };
  }

  // ---- settings, backup ---------------------------------------------------------------------------

  async setSettings(patch, actor) {
    this._human(actor, "change settings");
    const next = { ...this.settings, ...patch, review: { ...this.settings.review, ...(patch.review ?? {}) } };
    await this.store.put("settings", "main", next);
    this.settings = next;
    await this._log("settings_changed", null, { keys: Object.keys(patch) }, actor);
    return { ok: true, settings: next };
  }

  async exportAll() {
    return { format: "handoff-desk-backup/v1", owner: this.owner.id, data: await this.store.dump() };
  }

  async importAll(backup, actor) {
    this._human(actor, "restore a backup");
    if (backup?.format !== "handoff-desk-backup/v1" || backup.owner !== this.owner.id) return { ok: false, reason: "format", message: "This is not a backup of this desk." };
    const chain = await verifyChain(Object.values(backup.data.ledger ?? {}).sort((a, b) => a.seq - b.seq));
    if (!chain.ok) return { ok: false, reason: "chain", message: `This backup's log was changed (line ${chain.seq}).` };
    await this.store.load(backup.data);
    await this.init();
    await this._log("import", null, { items: Object.keys(backup.data.items ?? {}).length }, actor);
    return { ok: true };
  }
}

// Every change goes through one queue, so two clicks in a row never write over each other.
for (const name of [
  "openLink", "openFile", "stageOutgoing", "approveOutgoing", "releaseOutgoing", "undoOutgoing", "accept", "openCard", "cantDecide", "updateView",
  "saveDraft", "editDraft", "chooseOption", "decline", "releaseReply", "undoReply", "startCorrection", "setSettings", "importAll",
]) {
  const fn = Desk.prototype[name];
  Desk.prototype[name] = function queued(...args) {
    return this._serial(() => fn.apply(this, args));
  };
}

export { canonicalize };
