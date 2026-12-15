import test from "node:test";
import assert from "node:assert/strict";
import { prepareHandoff } from "../../src/core/handoff.mjs";
import { GateError } from "../../src/core/desk.mjs";
import { world, intakeFor, intakeArgs, human, agent, ADA, goodRequest } from "./helpers.mjs";

const Ada = human("Ada");
const Ben = human("Ben");

/** Ben's agent prepares a request, Ben approves and sends; Ada opens it. Returns the pieces. */
async function sendRequest(w, over = {}) {
  const prepared = await prepareHandoff(intakeArgs(over), intakeFor(), { now: w.now(), rng: w.rng });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const staged = await w.ben.stageOutgoing({ payload: prepared.payload, hash: prepared.hash }, agent("desk"));
  await w.ben.approveOutgoing(staged.item.id, Ben);
  const out = await w.ben.releaseOutgoing(staged.item.id, Ben);
  const opened = await w.ada.openLink(out.link);
  return { id: staged.item.id, prepared, out, opened };
}

const goodDraft = (over = {}) => ({
  text: "Harbor Hall fits: the quote says the deposit is refundable until 14 February.",
  evidence: [{ kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 due on booking, refundable until 14 February." }],
  review_hint: "Check the refund date in the quote.",
  ...over,
});

test("GATE-01 a request an agent prepared has no link and no file until a person approves it", async () => {
  const w = await world();
  const prepared = await prepareHandoff(intakeArgs(), intakeFor(), { now: w.now(), rng: w.rng });
  const { item } = await w.ben.stageOutgoing({ payload: prepared.payload, hash: prepared.hash }, agent("desk"));
  assert.equal(item.status, "staged");
  await assert.rejects(() => w.ben.getOutgoingLink(item.id), GateError);
  const approved = await w.ben.approveOutgoing(item.id, Ben);
  assert.equal(approved.item.status, "approved");
  const { link, file } = await w.ben.getOutgoingLink(item.id);
  assert.match(link, /^https:\/\/desk-a\.example\/#h=v1\./);
  assert.match(file, /handoff-desk\/v1/);
});

test("APPR-01 an agent can accept, approve, decide, decline or send nothing", async () => {
  const w = await world();
  const { id, prepared } = await sendRequest(w);
  const bot = agent("desk");
  for (const call of [
    () => w.ada.accept(id, bot), () => w.ada.chooseOption(id, "a", bot), () => w.ada.decline(id, "no thanks", bot),
    () => w.ada.releaseReply(id, bot), () => w.ben.approveOutgoing(id, bot), () => w.ben.releaseOutgoing(id, bot), () => w.ada.editDraft(id, { text: "x" }, bot),
    () => w.ada.setSettings({ private_words: [] }, bot), () => w.ada.cantDecide(id, "missing_info", bot), () => w.ada.undoReply(id, bot),
  ]) await assert.rejects(call, GateError);
  assert.equal((await w.ada.getItem(id)).status, "new");
  const stagedByAgentOnly = await prepareHandoff(intakeArgs({ title: "Another venue question" }), intakeFor(), { now: w.now(), rng: w.rng });
  const { item } = await w.ben.stageOutgoing({ payload: stagedByAgentOnly.payload }, bot);
  await assert.rejects(() => w.ben.approveOutgoing(item.id, bot), GateError);
  assert.ok(prepared.ok);
});

test("TEXT-01b / HAND-01 the request is stored exactly as it came, and opening it twice leaves one item", async () => {
  const w = await world();
  const { prepared, out, opened } = await sendRequest(w);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.item.request, prepared.payload);
  assert.equal(opened.item.status, "new");
  const again = await w.ada.openLink(out.link);
  assert.equal(again.duplicate, true);
  assert.equal((await w.ada.listItems()).length, 1);
});

test("TEXT-02h a link that was cut short adds nothing", async () => {
  const w = await world();
  const prepared = await prepareHandoff(intakeArgs(), intakeFor(), { now: w.now(), rng: w.rng });
  const cut = prepared.link.slice(0, prepared.link.length - 150);
  const r = await w.ada.openLink(cut);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "truncated");
  assert.match(r.message, /Only [\d,]+ of [\d,]+ characters arrived/);
  assert.equal((await w.ada.listItems()).length, 0);
  assert.equal((await w.ada.ledger()).length, 0);
});

test("HAND-02 a request for someone else's desk is not added, and decline needs a reason", async () => {
  const w = await world();
  const prepared = await prepareHandoff(intakeArgs(), intakeFor(), { now: w.now(), rng: w.rng });
  const wrong = await w.ben.openLink(prepared.link);
  assert.equal(wrong.reason, "wrong_desk");
  const { id } = await sendRequest(w, { title: "Second request about parking" });
  assert.equal((await w.ada.decline(id, "  ", Ada)).reason, "reason");
  assert.equal((await w.ada.decline(id, "Call me on 010-1234-5678", Ada)).reason, "warnings");
  const d = await w.ada.decline(id, "I am away that week.", Ada);
  assert.equal(d.ok, true);
  assert.equal((await w.ada.getItem(id)).status, "declined");
});

test("EVID-02d a draft with a quote that is not in the request cannot be approved; a true one can", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  assert.equal((await w.ada.accept(id, Ada)).ok, true);
  await w.ada.saveDraft(id, goodDraft({ evidence: [{ kind: "quote", source: "request", text: "The hall guarantees a full refund at any time." }] }));
  const locked = await w.ada.chooseOption(id, "a", Ada);
  assert.equal(locked.ok, false);
  assert.equal(locked.reason, "locked");
  assert.equal((await w.ada.getItem(id)).status, "accepted");
  await w.ada.saveDraft(id, goodDraft());
  const ok = await w.ada.chooseOption(id, "a", Ada, { elapsed_ms: 9000 });
  assert.equal(ok.ok, true);
  assert.equal((await w.ada.getItem(id)).status, "approved");
});

test("EVID-01b agent-written text with no evidence cannot be approved, a person's plain choice can", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, { text: "Book the hall.", evidence: [] });
  assert.equal((await w.ada.chooseOption(id, "a", Ada)).reason, "locked");
  await w.ada.editDraft(id, { text: "", evidence: [] }, Ada);
  assert.equal((await w.ada.chooseOption(id, "a", Ada)).ok, true);
});

test("PRIV-03f / META-01c / CLAIM-01c a draft with warnings needs a written reason to go on, and the reason is logged", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft({ text: "Let me think. I have sent the deposit. Call 010-1234-5678." }));
  const item = await w.ada.getItem(id);
  const checks = w.ada._checks(item);
  assert.ok(checks.inner.length > 0 && checks.claims.length > 0 && checks.privacy.length > 0);
  assert.equal((await w.ada.chooseOption(id, "a", Ada)).reason, "warnings");
  const sent = await w.ada.chooseOption(id, "a", Ada, { override_reason: "Ben asked for my number" });
  assert.equal(sent.ok, true);
  assert.ok((await w.ada.ledger()).some((e) => e.type === "override" && e.data.why === "Ben asked for my number"));
});

test("APPR-02 editing the draft after approval voids the approval, and the link goes away", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  assert.equal((await w.ada.getReplyLink(id)).link.startsWith("https://desk-b.example/#h="), true);
  const edited = await w.ada.editDraft(id, { text: goodDraft().text + " Also bring chairs." }, Ada);
  assert.equal(edited.ok, true);
  const item = await w.ada.getItem(id);
  assert.equal(item.status, "accepted");
  assert.equal(item.approval, null);
  await assert.rejects(() => w.ada.getReplyLink(id), GateError);
  assert.ok((await w.ada.ledger()).some((e) => e.type === "approval_voided"));
  const agentRedraft = await (async () => { await w.ada.chooseOption(id, "b", Ada); return w.ada.saveDraft(id, goodDraft({ text: "Different words that are still true to the quote." })); })();
  assert.equal(agentRedraft.ok, true);
  assert.equal((await w.ada.getItem(id)).approval, null);
});

test("LEDG-02a undo works until the link is copied; after that only a correction is possible", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  assert.equal((await w.ada.undoReply(id, Ada)).ok, true);
  assert.equal((await w.ada.getItem(id)).status, "accepted");
  await assert.rejects(() => w.ada.getReplyLink(id), GateError);
  await w.ada.chooseOption(id, "a", Ada);
  const released = await w.ada.releaseReply(id, Ada);
  assert.equal(released.ok, true);
  assert.equal((await w.ada.getItem(id)).status, "done");
  assert.equal((await w.ada.undoReply(id, Ada)).reason, "already_released");
  assert.equal((await w.ada.startCorrection(id, Ada)).ok, true);
  const second = await w.ada.chooseOption(id, "b", Ada);
  assert.equal(second.ok, true);
  assert.ok((await w.ada.getItem(id)).reply_out.payload.supersedes);
  const types = (await w.ada.ledger()).map((e) => e.type);
  assert.ok(types.includes("undone") && types.includes("correction_started"));
  assert.ok(types.filter((t) => t === "approved").length >= 3);
});

test("HAND-01b the reply comes back, is checked against the original request, and marks the item done", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada, { note: "Go with the hall." });
  const { link } = await w.ada.releaseReply(id, Ada);
  const back = await w.ben.openLink(link);
  assert.equal(back.ok, true);
  const item = await w.ben.getItem(id);
  assert.equal(item.status, "done");
  assert.equal(item.reply_in.payload.choice, "a");
  assert.equal(item.reply_in.checks.evidence.okCount, 1);
  assert.equal((await w.ben.openLink(link)).duplicate, true);
});

test("HAND-01c a declined reply marks the item declined with the reason", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.decline(id, "I am away that week.", Ada);
  const { link } = await w.ada.releaseReply(id, Ada);
  await w.ben.openLink(link);
  const item = await w.ben.getItem(id);
  assert.equal(item.status, "declined");
  assert.equal(item.reply_in.payload.reason, "I am away that week.");
});

test("EVID-02e a reply whose quote is not in the original request does not make the item done on the asking desk", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  const item = await w.ada.getItem(id);
  item.reply_out.payload.evidence = [{ kind: "quote", source: "request", text: "The hall waives the deposit completely." }];
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const forged = await encodeHandoff(item.reply_out.payload);
  const r = await w.ben.openLink(forged.hash);
  assert.equal(r.ok, true);
  assert.equal(r.flagged, true);
  assert.equal((await w.ben.getItem(id)).status, "sent");
});

test("HAND-03 replies that do not belong are refused: wrong request version, wrong sender, unknown request", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.decline(id, "Away that week.", Ada);
  const item = await w.ada.getItem(id);
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const mk = async (patch) => (await encodeHandoff({ ...item.reply_out.payload, ...patch })).hash;
  assert.equal((await w.ben.openLink(await mk({ request_fp: "0".repeat(64) }))).reason, "mismatch");
  assert.equal((await w.ben.openLink(await mk({ from: { name: "Eve", desk_id: "desk_eve", desk: "https://eve.example" } }))).reason, "wrong_sender");
  assert.equal((await w.ben.openLink(await mk({ reply_to: "r_unknown" }))).reason, "unknown_request");
});

test("ASK-02 'I can't decide yet' is logged as a failure, blocks the card until it is remade, and is remade with the missing part", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  const r = await w.ada.cantDecide(id, "missing_info", Ada);
  assert.equal(r.ok, true);
  assert.equal((await w.ada.getItem(id)).view.version, 2);
  assert.equal((await w.ada.chooseOption(id, "a", Ada)).reason, "view_pending");
  assert.equal((await w.ada.updateView(id, { already_checked: [] })).ok, false);
  assert.equal((await w.ada.cantDecide(id, "nonsense", Ada)).ok, false);
  assert.equal((await w.ada.updateView(id, { already_checked: ["Quote read", "Capacity 40 confirmed"] })).ok, true);
  const decided = await w.ada.chooseOption(id, "a", Ada, { elapsed_ms: 15000 });
  assert.equal(decided.ok, true);
  const m = await w.ada.metrics();
  assert.deepEqual([m.decided, m.one_go, m.reasks], [1, 0, 1]);
});

test("ASK-02d the check tool refuses while a card waits for its remake and names the card tool; the card tool says the same the other way", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  const check = { items: [{ ask: "Deposit terms", status: "done" }] };
  const plain = await w.ada.saveCheck(id, check);
  assert.equal(plain.reason, "no_draft");
  assert.doesNotMatch(plain.message, /website_update_view/);
  await w.ada.cantDecide(id, "missing_info", Ada);
  const waiting = await w.ada.saveCheck(id, check);
  assert.equal(waiting.reason, "no_draft");
  assert.match(waiting.message, /website_update_view/);
  assert.equal((await w.ada.updateView(id, { already_checked: ["Quote read"] })).ok, true);
  const back = await w.ada.updateView(id, { already_checked: ["Quote read"] });
  assert.equal(back.reason, "nothing_pending");
  assert.match(back.message, /website_save_check/);
});

test("ASK-03b one-go share counts only cards decided at their first showing", async () => {
  const w = await world();
  const ids = [];
  for (const title of ["First question", "Second question", "Third question"]) ids.push((await sendRequest(w, { title })).id);
  await w.ada.chooseOption(ids[0], "a", Ada, { elapsed_ms: 6000 });
  await w.ada.chooseOption(ids[1], "b", Ada, { elapsed_ms: 10000 });
  await w.ada.cantDecide(ids[2], "weak_reason", Ada);
  await w.ada.updateView(ids[2], { reason_for_you: "It keeps your Friday free." });
  await w.ada.chooseOption(ids[2], "a", Ada, { elapsed_ms: 30000 });
  const m = await w.ada.metrics();
  assert.deepEqual([m.decided, m.one_go, m.reasks, m.median_seconds], [3, 2, 1, 10]);
});

test("LEDG-01d the desk's log checks out after real work, and a changed line is found", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  assert.deepEqual(await w.ada.verifyLedger(), { ok: true });
  assert.deepEqual(await w.ben.verifyLedger(), { ok: true });
  const dump = await w.ada.store.dump();
  const k = Object.keys(dump.ledger)[2];
  dump.ledger[k].actor.name = "Mallory";
  await w.ada.store.load(dump);
  const broken = await w.ada.verifyLedger();
  assert.equal(broken.ok, false);
  assert.equal(broken.seq, 3);
});

test("KEY-01b a backup holds no key and restores the desk; a backup with a changed log is refused", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  const backup = await w.ada.exportAll();
  assert.ok(!JSON.stringify(backup).match(/\bsk-[A-Za-z0-9]|api[_-]?key|Bearer /i));
  const fresh = (await world()).ada;
  assert.equal((await fresh.importAll(backup, Ada)).ok, true);
  assert.equal((await fresh.getItem(id)).status, "accepted");
  const tampered = structuredClone(backup);
  const k = Object.keys(tampered.data.ledger)[0];
  tampered.data.ledger[k].type = "declined";
  assert.equal((await fresh.importAll(tampered, Ada)).reason, "chain");
  assert.equal((await fresh.importAll({ ...backup, owner: "desk_other" }, Ada)).reason, "format");
});

test("RVW-02b the desk's plan puts waiting cards into tonight's review and shows how long it takes", async () => {
  const w = await world();
  for (const title of ["One", "Two", "Three"]) await sendRequest(w, { title });
  const plan = await w.ada.plan();
  assert.equal(plan.tonight.length, 3);
  assert.ok(plan.minutes > 0 && plan.minutes <= plan.budget);
  assert.equal(plan.review_at, "2027-01-05T12:00:00.000Z");
});

// A long random walk: whatever the order of clicks and agent calls, the promises hold.
test("APPR-05 random walk: no approval without a person, the log stays whole, no link without approval", async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const w = await world({ seed });
    const rnd = w.rng;
    const ids = [];
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const actors = [Ada, agent("worker"), agent("verifier")];
    for (let step = 0; step < 80; step++) {
      const roll = rnd();
      try {
        if (roll < 0.1 || ids.length === 0) ids.push((await sendRequest(w, { title: `Request ${seed}-${step}` })).id);
        else {
          const id = pick(ids);
          const actor = pick(actors);
          const calls = [
            () => w.ada.accept(id, actor), () => w.ada.saveDraft(id, rnd() < 0.5 ? goodDraft() : { text: "Plain claim", evidence: [] }, actor),
            () => w.ada.chooseOption(id, pick(["a", "b", "zzz"]), actor, { override_reason: rnd() < 0.5 ? "because" : "" }),
            () => w.ada.editDraft(id, { text: pick(["", "I have sent it.", goodDraft().text]) }, actor), () => w.ada.decline(id, pick(["", "away"]), actor),
            () => w.ada.releaseReply(id, actor), () => w.ada.undoReply(id, actor), () => w.ada.cantDecide(id, pick(["missing_info", "x"]), actor),
            () => w.ada.updateView(id, { already_checked: ["a"], reason_for_you: "b" }, actor), () => w.ada.startCorrection(id, actor), () => w.ada.getReplyLink(id),
          ];
          await pick(calls)();
        }
      } catch (error) {
        assert.ok(error instanceof GateError, `unexpected ${error?.stack}`);
      }
      w.advance(1000);
    }
    for (const entry of await w.ada.ledger()) {
      if (["approved", "declined", "link_released", "card_decided", "accepted"].includes(entry.type)) assert.equal(entry.actor.kind, "human", `${entry.type} by ${entry.actor.kind}`);
    }
    assert.deepEqual(await w.ada.verifyLedger(), { ok: true });
    for (const item of await w.ada.listItems()) {
      if (item.reply_out) assert.ok(item.approval, "a reply exists without an approval");
      if (item.status === "done") assert.ok(item.reply_out?.released);
      assert.ok(["new", "accepted", "approved", "done", "declined"].includes(item.status));
      if (!item.approval) await assert.rejects(() => w.ada.getReplyLink(item.id), GateError);
    }
  }
});

test("TEXT-01c the original request never changes while a desk works on it", async () => {
  const w = await world();
  const { id, prepared } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.cantDecide(id, "unclear_situation", Ada);
  await w.ada.updateView(id, { situation_plain: "Ben needs a venue by Friday." });
  await w.ada.chooseOption(id, "a", Ada);
  assert.deepEqual((await w.ada.getItem(id)).request, prepared.payload);
  assert.deepEqual(goodRequest().card.options.length, 2);
  assert.equal(ADA.id, "desk_ada");
});

test("ASK-04c an agent writes the card, only a person attaches material, and the whole request reaches the intake without a model", async () => {
  const w = await world();
  const c = goodRequest().card;
  assert.ok((await w.ben.getCompose()).version === 0);
  const first = await w.ben.saveCompose({ to_id: "desk_ada", title: "Pick a venue", text: "Please compare the two halls.", card: { situation: c.situation, due: c.due } }, agent("desk"));
  assert.equal(first.ok, true);
  assert.ok(first.gaps.missing.includes("card.options") || first.gaps.missing.some((m) => m.startsWith("card.")));
  await assert.rejects(() => w.ben.addAttachment({ name: "hall-quote.txt", text: "Deposit of 400." }, agent("desk")), GateError);
  const att = await w.ben.addAttachment({ name: "hall-quote.txt", text: goodRequest().attachments[0].text }, Ben);
  assert.equal(att.ok, true);
  const full = await w.ben.saveCompose({ done_when: "Ben can book one venue", card: { options: c.options, recommendation: c.recommendation, if_late: c.if_late } }, agent("desk"));
  assert.deepEqual(full.gaps, { missing: [], problems: [] });
  const args = await w.ben.composeArgs();
  assert.equal(args.attachments[0].text, goodRequest().attachments[0].text);
  const prepared = await prepareHandoff(args, intakeFor(), { now: w.now(), rng: w.rng });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const staged = await w.ben.stageOutgoing({ payload: prepared.payload, hash: prepared.hash }, agent("desk"));
  assert.equal(staged.item.status, "staged");
  await assert.rejects(() => w.ben.getOutgoingLink(staged.item.id), GateError);
  await assert.rejects(() => w.ben.discardOutgoing(staged.item.id, agent("desk")), GateError);
  assert.equal((await w.ben.discardOutgoing(staged.item.id, Ben)).ok, true);
  assert.equal((await w.ben.getItem(staged.item.id)).status, "discarded");
  assert.deepEqual(await w.ben.verifyLedger(), { ok: true });
  assert.equal((await w.ben.saveCompose({ title: "x".repeat(200) }, agent("desk"))).reason, "too_long");
});

test("EVID-03 the verifier's check is saved against the draft it saw, lists every ask, and is out of date after a new draft", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  assert.equal((await w.ada.saveCheck(id, { items: [{ ask: "Deposit terms", status: "done" }] })).reason, "no_draft");
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  assert.equal((await w.ada.saveCheck(id, { items: [] })).reason, "shape");
  assert.equal((await w.ada.saveCheck(id, { items: [{ ask: "Deposit terms", status: "maybe" }] })).reason, "shape");
  const ok = await w.ada.saveCheck(id, { items: [{ ask: "Deposit terms", status: "done", note: "Quote says 400, refundable until 14 February." }, { ask: "Parking", status: "not_done" }], summary: "One of two asks answered." });
  assert.equal(ok.ok, true);
  const item = await w.ada.getItem(id);
  assert.equal(item.verification.draft_version, item.draft.version);
  assert.equal(item.verification.by, "verifier");
  await w.ada.saveDraft(id, goodDraft({ text: goodDraft().text + " Parking is not covered." }));
  const later = await w.ada.getItem(id);
  assert.ok(later.verification.draft_version < later.draft.version);
  assert.ok((await w.ada.ledger()).some((e) => e.type === "check_saved" && e.data.not_done === 1));
});

test("RVW-01d the hours a sender was told stay as built, while the owner may change how many minutes to read", async () => {
  const { Desk } = await import("../../src/core/desk.mjs");
  const { MemoryStore } = await import("../../src/core/store.mjs");
  const { ADA } = await import("./helpers.mjs");
  const published = { time: "21:00", cutoff: "20:30", tz: "Asia/Seoul", minutes: 15 };
  const d = await new Desk({ store: new MemoryStore(), owner: ADA, review: published }).init();
  assert.deepEqual([d.settings.review.time, d.settings.review.cutoff, d.settings.review.minutes], ["21:00", "20:30", 15]);
  await d.setSettings({ review: { time: "23:00", cutoff: "22:00", tz: "UTC", minutes: 25 } }, human("Ada"));
  assert.deepEqual([d.settings.review.time, d.settings.review.cutoff, d.settings.review.tz, d.settings.review.minutes], ["21:00", "20:30", "Asia/Seoul", 25]);
  const again = await new Desk({ store: d.store, owner: ADA, review: published }).init();
  assert.deepEqual([again.settings.review.time, again.settings.review.minutes], ["21:00", 25]);
});

test("HAND-07 a link made outside the intake is held to the intake's card, size and privacy rules, and nothing is saved", async () => {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const w = await world();
  const prepared = await prepareHandoff(intakeArgs(), intakeFor(), { now: w.now(), rng: w.rng });
  const base = prepared.payload;
  const forge = async (change) => (await encodeHandoff({ ...structuredClone(base), ...change })).hash;
  const card = (over) => ({ ...structuredClone(base.card), ...over });
  const option = (i) => ({ id: `x${i}`, title: `Choice ${i}`, changes: `What choice ${i} changes.` });
  const cases = [
    ["a card with no if_late", { card: card({ if_late: "" }) }, /card\.if_late/],
    ["a card with one choice", { card: card({ options: [base.card.options[0]] }) }, /card\.options/],
    ["a card with five choices", { card: card({ options: [1, 2, 3, 4, 5].map(option), recommendation: { option: "x1", why: "It is the first." } }) }, /more than four choices/],
    ["a card whose recommendation points nowhere", { card: card({ recommendation: { option: "zz", why: "No such choice." } }) }, /does not exist/],
    ["a title past the limit", { title: "T".repeat(141) }, /title is longer than 140/],
    ["six attachments", { attachments: Array.from({ length: 6 }, (_, i) => ({ name: `a${i}.txt`, mime: "text/plain", text: "x" })) }, /more than 5 attachments/],
    ["an attachment with no name", { attachments: [{ name: "", mime: "text/plain", text: "x" }] }, /attachment has no name/],
    ["no done_when", { fields: { ...base.fields, done_when: "" } }, /done_when/],
    ["no sender name", { from: { ...base.from, name: "" } }, /from\.name/],
  ];
  for (const [name, change, pattern] of cases) {
    const r = await w.ada.openLink(await forge(change));
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, "incomplete", name);
    assert.match(r.message, pattern, name);
    assert.match(r.message, /not added/, name);
  }
  // Personal details are refused the way the intake refuses them, and the message never repeats them.
  const email = await w.ada.openLink(await forge({ text: `${base.text} Write to ben.k@example.com.` }));
  assert.equal(email.reason, "private");
  assert.match(email.message, /an email address/);
  assert.ok(!JSON.stringify(email).includes("example.com") && !JSON.stringify(email).includes("ben.k"));
  assert.equal((await w.ada.openLink(await forge({ card: card({ situation: "Pay with card 4242 4242 4242 4242." }) }))).reason, "private");
  assert.equal((await w.ada.openLink(await forge({ attachments: [{ name: "n.txt", mime: "text/plain", text: "call +1 415 555 0132" }] }))).reason, "private");
  assert.equal((await w.ada.listItems()).length, 0);
  assert.equal((await w.ada.ledger()).length, 0);
  // The whole request, as the intake made it, still opens.
  assert.equal((await w.ada.openLink(prepared.link)).ok, true);
});

// PRIV-03g: the desk that receives a link checks every part that travelled, whatever made the link.
test("PRIV-03g an email in any part of a received request keeps it out, and the same request without it is added", async () => {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const { BEN } = await import("./helpers.mjs");
  const MAIL = "ben.kim@example.com";
  const base = () => ({
    ...goodRequest(),
    from: { name: "Ben", desk_id: BEN.id, desk: BEN.origin },
    to: { name: "Ada", desk_id: ADA.id, desk: ADA.origin },
  });
  const places = {
    title: (p) => { p.title = `Venue ${MAIL}`; },
    text: (p) => { p.text += ` ${MAIL}`; },
    from_name: (p) => { p.from.name = `Ben ${MAIL}`; },
    deliverable: (p) => { p.fields.deliverable = MAIL; },
    done_when: (p) => { p.fields.done_when = MAIL; },
    if_late: (p) => { p.fields.if_late = MAIL; },
    card_situation: (p) => { p.card.situation = `Ask ${MAIL} which venue.`; },
    option_changes: (p) => { p.card.options[1].changes = `${MAIL} waits`; },
    attachment_name: (p) => { p.attachments[0].name = `${MAIL}.txt`; },
    attachment_type: (p) => { p.attachments[0].mime = `text/plain ${MAIL}`; },
    extra_part: (p) => { p.notes = MAIL; },
    extra_key: (p) => { p[MAIL] = 1; },
    nested: (p) => { p.meta = { a: { b: [{ c: MAIL }] } }; },
  };
  const link = async (p) => `${ADA.origin}/${(await encodeHandoff(p)).hash}`;
  const w = await world();
  const clean = await w.ada.openLink(await link(base()));
  assert.equal(clean.ok, true, JSON.stringify(clean));
  for (const [place, change] of Object.entries(places)) {
    const w2 = await world();
    const p = base();
    change(p);
    const r = await w2.ada.openLink(await link(p));
    assert.equal(r.ok, false, `${place} was added`);
    assert.match(r.reason, /^(private|incomplete)$/, `${place}: ${r.reason}`);
    assert.ok(!JSON.stringify(r).includes("example.com"), `${place} repeated the address`);
    assert.equal((await w2.ada.listItems?.())?.length ?? 0, 0, `${place} left an item`);
  }
});

test("PRIV-03h the sender's own personal words are read in every part that travels, and approving needs a reason", async () => {
  const w = await world();
  await w.ben.setSettings({ private_words: ["Falcon"] }, Ben);
  const prepared = await prepareHandoff(intakeArgs({ attachments: [{ name: "Falcon-plan.txt", text: "Capacity 40." }] }), intakeFor(), { now: w.now(), rng: w.rng });
  assert.equal(prepared.ok, true);
  const { item } = await w.ben.stageOutgoing({ payload: prepared.payload, hash: prepared.hash }, agent("desk"));
  assert.deepEqual(item.privacy.map((f) => f.kind), ["word"]);
  assert.equal((await w.ben.approveOutgoing(item.id, Ben)).reason, "warnings");
  assert.equal((await w.ben.approveOutgoing(item.id, Ben, { override_reason: "Falcon is the public name of the venue" })).ok, true);
  // A part nobody listed is read too.
  const w3 = await world();
  await w3.ben.setSettings({ private_words: ["Falcon"] }, Ben);
  const p2 = await prepareHandoff(intakeArgs(), intakeFor(), { now: w3.now(), rng: w3.rng });
  const sneaky = { ...p2.payload, notes: "Falcon" };
  const staged = await w3.ben.stageOutgoing({ payload: sneaky }, agent("desk"));
  assert.deepEqual(staged.item.privacy.map((f) => f.kind), ["word"]);
});

test("APPR-04b what the person did is recorded: a saved file is not called a copied link", async () => {
  const w = await world();
  const prepared = await prepareHandoff(intakeArgs(), intakeFor(), { now: w.now(), rng: w.rng });
  const { item } = await w.ben.stageOutgoing({ payload: prepared.payload, hash: prepared.hash }, agent("desk"));
  await w.ben.approveOutgoing(item.id, Ben);
  await w.ben.releaseOutgoing(item.id, Ben, "file");
  const sent = await w.ben.getItem(item.id);
  assert.equal(sent.status, "sent");
  assert.equal(sent.release.how, "file");
  const out = await w.ben.getOutgoingLink(item.id);
  const opened = await w.ada.openLink(out.link);
  await w.ada.chooseOption(opened.item.id, "a", Ada, {});
  await w.ada.releaseReply(opened.item.id, Ada, "link");
  assert.equal((await w.ada.getItem(opened.item.id)).reply_out.how, "link");
});

test("EVID-02g a reply the checks stopped is replaced by the replier's corrected reply", async () => {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const invented = { kind: "quote", source: "reference:notes.md", text: "The hall's owner confirmed in writing that the deposit is waived." };
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  await w.ada.releaseReply(id, Ada);
  const first = (await w.ada.getItem(id)).reply_out.payload;
  // The link is changed on the way: the sender's desk finds nothing it can check, and does not call it answered.
  const stopped = await w.ben.openLink((await encodeHandoff({ ...first, evidence: [invented] })).hash);
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.flagged, true);
  assert.equal((await w.ben.getItem(id)).status, "sent");
  // A second link for the same reply is not taken as a new answer.
  assert.equal((await w.ben.openLink((await encodeHandoff({ ...first })).hash)).reason, "already_answered");
  // The replier corrects the reply (a new one that replaces it); the sender's desk takes that one.
  assert.equal((await w.ada.startCorrection(id, Ada)).ok, true);
  assert.equal((await w.ada.chooseOption(id, "a", Ada)).ok, true);
  const corrected = (await w.ada.getItem(id)).reply_out.payload;
  assert.equal(corrected.supersedes, first.id);
  const second = await w.ben.openLink((await encodeHandoff({ ...corrected })).hash);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.flagged, false);
  const after = await w.ben.getItem(id);
  assert.equal(after.status, "done");
  assert.equal(after.reply_in.flagged, false);
});

test("EVID-02f a reference the sender keeps cannot make a reply count as answered; only a quote this desk checked does", async () => {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const real = { kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 due on booking, refundable until 14 February." };
  const note = { kind: "quote", source: "reference:style.md", text: "Always write dates as 14 February, never 14/02." };
  const invented = { kind: "quote", source: "reference:notes.md", text: "The hall's owner confirmed in writing that the deposit is waived." };
  // Each case is a fresh pair of desks. The reply is made by Ada's desk and changed on the way, as any link can be.
  const arrive = async (patch) => {
    const w = await world();
    const { id } = await sendRequest(w);
    await w.ada.accept(id, Ada);
    await w.ada.saveDraft(id, goodDraft());
    await w.ada.chooseOption(id, "a", Ada);
    const item = await w.ada.getItem(id);
    const link = (await encodeHandoff({ ...item.reply_out.payload, ...patch })).hash;
    const r = await w.ben.openLink(link);
    assert.equal(r.ok, true, JSON.stringify(r));
    return { r, item: await w.ben.getItem(id) };
  };
  // A result backed only by a reference no desk can check is not an answer.
  const only = await arrive({ evidence: [invented] });
  assert.equal(only.r.flagged, true);
  assert.equal(only.item.status, "sent");
  assert.equal(only.item.reply_in.checks.why, "nothing_checked");
  assert.equal(only.item.reply_in.checks.from_reference, 1);
  assert.deepEqual(only.item.reply_in.checks.unchecked.map((e) => e.source), ["reference:notes.md"]);
  // A result with no evidence at all is not an answer either.
  const bare = await arrive({ evidence: [] });
  assert.equal(bare.item.status, "sent");
  assert.equal(bare.item.reply_in.checks.why, "nothing_checked");
  // A checked quote makes it one, and the reference is listed as unchecked beside it.
  const both = await arrive({ evidence: [real, note] });
  assert.equal(both.r.flagged, false);
  assert.equal(both.item.status, "done");
  assert.equal(both.item.reply_in.checks.evidence.okCount, 1);
  assert.equal(both.item.reply_in.checks.from_reference, 1);
  // A quote that fails stops the reply whether or not it carries a result.
  const wrong = { kind: "quote", source: "request", text: "The hall waives the deposit completely." };
  const stopped = await arrive({ evidence: [real, wrong] });
  assert.equal(stopped.item.status, "sent");
  assert.equal(stopped.item.reply_in.checks.why, "bad_quote");
  const stoppedNoResult = await arrive({ result: "", evidence: [wrong] });
  assert.equal(stoppedNoResult.item.status, "sent");
  assert.equal(stoppedNoResult.item.reply_in.checks.why, "bad_quote");
  // A plain choice with nothing to check is an answer.
  const plain = await arrive({ result: "", evidence: [] });
  assert.equal(plain.item.status, "done");
  assert.equal(plain.item.reply_in.checks.why, null);
  // A reply with a null in its evidence list is refused or flagged, never a crash.
  const odd = await arrive({ evidence: [null, real] });
  assert.ok(["sent", "done"].includes(odd.item.status));
});

// ---- the send check reads what travels in the quotes, and the quotes in the sentence (12/14, judge 5 gaps) ----

test("EVID-02h a passage in quotation marks in the draft's text must be in the request, even when the listed quotes are true", async () => {
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  // One true quote in the list, and a made-up one in the sentence the person reads and Ben receives.
  const madeUp = 'The hall wrote: "Full refund at any time, no questions asked, until the day of the event." Book it.';
  await w.ada.saveDraft(id, goodDraft({ text: madeUp }));
  const saved = await w.ada.getItem(id);
  assert.equal(w.ada._checks(saved).evidence.canComplete, true, "the listed quote is true");
  const stopped = await w.ada.chooseOption(id, "a", Ada);
  assert.equal(stopped.ok, false, "a made-up quote in the text was approved");
  assert.equal(stopped.reason, "locked");
  assert.equal((await w.ada.getItem(id)).status, "accepted");
  assert.equal((await w.ada.getItem(id)).reply_out ?? null, null, "a reply was made from a stopped draft");
  // The request's own words in quotation marks pass, and so do short labels and the card's own words.
  await w.ada.editDraft(id, { text: 'Its quote says "Deposit of 400 due on booking, refundable until 14 February." Choose "Harbor Hall" ("Pick a venue for the March offsite").' }, Ada);
  const ok = await w.ada.chooseOption(id, "a", Ada);
  assert.equal(ok.ok, true, JSON.stringify(ok.checks?.textQuotes));
  assert.ok(!ok.item.reply_out.payload.result.includes("Full refund"), "the made-up quote went out");
});

test("PRIV-03i a personal detail that is only inside a quote leaves the desk only with a written reason", async () => {
  const w = await world();
  await w.ada.setSettings({ private_words: ["Hanna Berg"], references: [{ name: "home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March." }] }, Ada);
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  const note = { kind: "quote", source: "reference:home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March." };
  await w.ada.saveDraft(id, goodDraft({ evidence: [goodDraft().evidence[0], note] }));
  const stopped = await w.ada.chooseOption(id, "a", Ada);
  assert.equal(stopped.ok, false, "a personal word inside a quote went out without a reason");
  assert.equal(stopped.reason, "warnings");
  assert.equal((await w.ada.getItem(id)).reply_out ?? null, null);
  // With the quote taken out, nothing is left to explain.
  await w.ada.editDraft(id, { evidence: [goodDraft().evidence[0]] }, Ada);
  const clean = await w.ada.chooseOption(id, "a", Ada);
  assert.equal(clean.ok, true);
  await w.ada.undoReply(id, Ada);
  // With a reason it goes, and the reason is in the log beside the count of what was found.
  await w.ada.editDraft(id, { evidence: [goodDraft().evidence[0], note] }, Ada);
  const sent = await w.ada.chooseOption(id, "a", Ada, { override_reason: "Hanna agreed to be named" });
  assert.equal(sent.ok, true);
  assert.ok((await w.ada.ledger()).some((e) => e.type === "override" && e.data.why === "Hanna agreed to be named" && e.data.warnings === 1));
});

// ---- 12/15 session 7: what arrives in a reply is read as hard as what leaves (judge 6 gaps) ------------------

async function arriveReply(patch) {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const w = await world();
  const { id } = await sendRequest(w);
  await w.ada.accept(id, Ada);
  await w.ada.saveDraft(id, goodDraft());
  await w.ada.chooseOption(id, "a", Ada);
  const item = await w.ada.getItem(id);
  const link = (await encodeHandoff({ ...item.reply_out.payload, ...patch })).hash;
  const r = await w.ben.openLink(link);
  return { r, id, w, item: await w.ben.getItem(id) };
}

test("EVID-02j a reply that arrives with a made-up passage in its text, beside a true listed quote, is not marked answered", async () => {
  const lie = 'The hall wrote: "Full refund at any time, no questions asked, until the day of the event." Book it.';
  const bad = await arriveReply({ result: lie });
  assert.equal(bad.r.ok, true);
  assert.equal(bad.r.flagged, true, "a link made by anything else carried a made-up quote and was marked answered");
  assert.equal(bad.item.status, "sent");
  assert.equal(bad.item.reply_in.checks.why, "bad_text_quote");
  assert.equal(bad.item.reply_in.checks.text_quotes.badCount, 1);
  const inNote = await arriveReply({ note: 'They also said "the deposit is waived for early bookings of any size".' });
  assert.equal(inNote.item.status, "sent");
  assert.equal(inNote.item.reply_in.checks.why, "bad_text_quote");
  // The request's own words in quotation marks, and plain text, still pass.
  const fine = await arriveReply({ result: 'Its quote says "Deposit of 400 due on booking, refundable until 14 February." Choose "Harbor Hall".' });
  assert.equal(fine.r.flagged, false, JSON.stringify(fine.item.reply_in.checks.text_quotes));
  assert.equal(fine.item.status, "done");
});

test("LINK-04 a reply too big to be a reply is not added: its text, its notes and its list of quotes keep to the same sizes", async () => {
  const real = { kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 due on booking, refundable until 14 February." };
  const huge = await arriveReply({ result: "Harbor Hall fits. ".repeat(2000) });
  assert.equal(huge.r.ok, false);
  assert.equal(huge.r.reason, "too_big");
  assert.equal((await huge.w.ben.getItem(huge.id)).reply_in ?? null, null);
  const many = await arriveReply({ evidence: Array.from({ length: 200 }, () => real) });
  assert.equal(many.r.ok, false);
  assert.equal(many.r.reason, "too_big");
  const longNote = await arriveReply({ note: "x".repeat(25000) });
  assert.equal(longNote.r.reason, "too_big");
  const longQuote = await arriveReply({ evidence: [{ ...real, text: "y".repeat(25000) }] });
  assert.equal(longQuote.r.reason, "too_big");
  const ok = await arriveReply({});
  assert.equal(ok.r.ok, true);
});
