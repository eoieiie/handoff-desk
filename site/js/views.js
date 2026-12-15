// The desk's screens. Each function builds one part of the page from the desk's data and calls back
// into `ctx` for anything that changes something. A button here is a person's click: the only way
// to accept, decide, approve or send (APPR-01).
import { h, when, clock, toLocalInput, fromLocalInput, copyText, download, toast, clip, plural } from "./dom.js";
import { runChecks, sourcesFor } from "../core/checks.mjs";
import { TAGS } from "../core/card.mjs";
import { ENTRY_TEXT } from "../core/ledger.mjs";
import { evidenceReasonText } from "../core/evidence.mjs";
import { prepareHandoff, LIMITS } from "../core/handoff.mjs";
import { MAX_FILE_CHARS } from "../core/link.mjs";
import { exampleFields, exampleDue } from "./example.js";

// A file is looked at by its size before it is read, so a huge one is not loaded into the page (LINK-03c).
const MAX_FILE_BYTES = MAX_FILE_CHARS * 3;
const MAX_ATTACHMENT_BYTES = LIMITS.attachmentText * 4;
const MAX_BACKUP_BYTES = 50_000_000;

const STATUS = {
  in: { new: ["New", "new"], accepted: ["Help requested", "work"], approved: ["Chosen, reply link not copied", "ready"], done: ["Reply link copied", "done"], declined: ["Declined", "declined"] },
  out: { staged: ["Needs your approval", "new"], approved: ["Approved, link not copied yet", "ready"], sent: ["Link copied, delivery unconfirmed", "work"], done: ["Answer arrived", "ready"], declined: ["Declined", "declined"], discarded: ["Discarded", "declined"] },
};
/** [label, tone]. A draft the checks stopped says "Draft needs a fix"; one they passed says "Draft ready". */
export const statusOf = (item, locked) => {
  if (item.dir === "in" && item.status === "accepted" && item.draft) return locked ? ["Draft needs a fix", "bad"] : ["Draft ready to read", "ready"];
  // What the person did is what is said: a copied link and a saved file are not a delivery.
  if (item.dir === "out" && item.status === "sent" && item.reply_in?.flagged) return ["Reply arrived, not marked answered", "bad"];
  if (item.dir === "out" && item.status === "sent" && item.release?.how === "file") return ["File saved, delivery unconfirmed", "work"];
  if (item.dir === "in" && item.status === "done" && item.reply_out?.how === "file") return ["Reply file saved", "done"];
  return STATUS[item.dir === "in" ? "in" : "out"][item.status] ?? [item.status, "work"];
};
const LETTER = (i) => String.fromCharCode(65 + i);

/**
 * Where a request stands, in one line, so a click is never taken for a send. Steps before the current one are
 * done, the current one is marked, and a step this desk cannot see is never marked done.
 */
function flow(labels, at, hints = {}) {
  return h("ol", { class: "flow", "aria-label": "Where this stands" }, labels.map((label, i) =>
    h("li", { class: i < at ? "done" : i === at ? "now" : "todo", title: hints[i] ?? null, "aria-current": i === at ? "step" : null }, h("i", { "aria-hidden": "true" }, i < at ? "✓" : i === at ? "●" : "○"), label)));
}
const outFlow = (at) => flow(["Prepared", "Approved", "Link copied", "Arrived"], at);
const inFlow = (item, at) => flow([item.reply_out?.payload?.status === "declined" ? "Decline" : "Choose", "Approved", "Link copied", "Arrives"], at, { 3: "This desk cannot see when it arrives." });
const chip = (item, locked) => { const [label, tone] = statusOf(item, locked); return h("span", { class: `chip chip-${tone}` }, h("i", { class: "dot", "aria-hidden": "true" }), label); };
const peerOf = (ctx, item) => (item.dir === "in" ? item.request.from.name : item.request.to.name);
const btn = (label, props = {}) => h("button", { type: "button", ...props }, label);

// ---- top bar and rail ---------------------------------------------------------------------------------

export function topbar(ctx) {
  const { OWNER, state } = ctx;
  const nav = (view, label) => btn(label, { class: `ghost${state.view === view ? " on" : ""}`, "aria-pressed": state.view === view ? "true" : "false", onClick: () => ctx.go(view) });
  return [
    h("div", { class: "brand" }, h("span", { class: "mark", "aria-hidden": "true" }), h("h1", {}, `${OWNER.name}'s desk`)),
    h("div", { class: "actions" }, btn("Write a request", { class: "primary", onClick: () => ctx.go("compose") }), nav("link", "Open a link"), nav("activity", "Activity"), nav("settings", "Settings")),
  ];
}

export function rail(ctx) {
  const { data, state } = ctx;
  const items = data.items.filter((i) => i.status !== "discarded");
  const byId = new Map(items.map((i) => [i.id, i]));
  const tonight = data.plan.tonight.map((c) => byId.get(c.id)).filter(Boolean);
  const later = data.plan.later.map((c) => byId.get(c.id)).filter(Boolean);
  const open = items.filter((i) => i.dir === "in" && ["new", "accepted", "approved"].includes(i.status));
  const toApprove = items.filter((i) => i.dir === "out" && i.status === "staged");
  const toPassOn = items.filter((i) => i.dir === "out" && i.status === "approved");
  const waiting = items.filter((i) => i.dir === "out" && i.status === "sent");
  const closed = data.items.filter((i) => ["done", "declined", "discarded"].includes(i.status));
  const tabs = [["tonight", "Tonight", tonight.length + toApprove.length], ["inbox", "Inbox", open.length], ["sent", "Outgoing", toPassOn.length + waiting.length], ["done", "Done", closed.length]];
  const row = (item, minutes) => h("li", {}, h("button", { type: "button", class: `row${state.selected === item.id && !["compose", "link", "activity", "settings"].includes(state.view) ? " on" : ""}`, onClick: () => ctx.select(item.id) },
    h("span", { class: `dot tone-${statusOf(item)[1]}`, "aria-hidden": "true" }),
    h("span", { class: "row-main" }, h("span", { class: "row-title" }, item.request.title), h("span", { class: "row-meta" }, `${item.dir === "in" ? "from" : "to"} ${peerOf(ctx, item)} · ${item.request.card?.due ? `due ${when(item.request.card.due, ctx.OWNER.tz)}` : "no date"}`)),
    lateUrgent.has(item.id) ? h("span", { class: "row-min row-late", title: "It came after the cutoff and is due before the next review after tonight." }, "late, urgent") : null,
    minutes ? h("span", { class: "row-min" }, `${minutes} min`) : null));
  const minutesById = new Map(data.plan.tonight.map((c) => [c.id, c.minutes]));
  const lateUrgent = new Set(data.plan.tonight.filter((c) => c.late_urgent).map((c) => c.id));
  const head = (text, sub) => h("p", { class: "rail-head" }, text, sub ? h("span", {}, sub) : null);
  const rows = (list, withMinutes) => h("ul", { class: "rows" }, list.map((i) => row(i, withMinutes ? minutesById.get(i.id) : null)));
  const next = `Next review ${when(data.plan.review_at, ctx.OWNER.tz)}`;
  let body;
  if (state.tab === "tonight") {
    body = [
      toApprove.length ? [head(`To approve · ${toApprove.length}`), rows(toApprove)] : null,
      tonight.length ? [head(`${plural(tonight.length, "request")} to decide · about ${data.plan.minutes} min (estimate)`, next), rows(tonight, true)]
        : toApprove.length ? head("No incoming request to decide tonight.", next) : [head("Nothing to decide tonight.", next), h("p", { class: "rail-empty" }, "Requests wait here for the review.")],
      later.length ? h("div", { class: "later" }, head("Later"), rows(later)) : null,
    ];
  } else if (state.tab === "sent") {
    body = toPassOn.length || waiting.length
      ? [toPassOn.length ? [head(`Approved, link not copied · ${toPassOn.length}`), rows(toPassOn)] : null, waiting.length ? [head(`Waiting for an answer · ${waiting.length}`, "delivery unconfirmed"), rows(waiting)] : null]
      : h("p", { class: "rail-empty" }, "Nothing waiting for a reply.");
  } else {
    const list = state.tab === "inbox" ? open : closed;
    body = list.length ? rows(list) : h("p", { class: "rail-empty" }, state.tab === "inbox" ? "No open requests." : "Nothing finished yet.");
  }
  return [
    h("div", { class: "tabs", role: "tablist" }, tabs.map(([key, label, n]) => h("button", { type: "button", role: "tab", "aria-selected": state.tab === key ? "true" : "false", class: `tab${state.tab === key ? " on" : ""}`, onClick: () => ctx.tab(key) }, label, n ? h("b", { class: "count" }, String(n)) : null))),
    body,
  ].flat(Infinity).filter(Boolean);
}

// ---- the stage ------------------------------------------------------------------------------------------

export function stage(ctx) {
  const { state, data } = ctx;
  const notice = state.notice ? h("p", { class: `notice notice-${state.notice.tone}`, role: "status" }, h("span", {}, state.notice.text, state.notice.more ? h("span", { class: "wide-only" }, ` ${state.notice.more}`) : null), btn("Dismiss", { class: "link", onClick: () => { state.notice = null; ctx.render(); } })) : null;
  const body = (() => {
    if (state.view === "compose") return composeView(ctx);
    if (state.view === "link") return linkView(ctx);
    if (state.view === "activity") return activityView(ctx);
    if (state.view === "settings") return settingsView(ctx);
    const item = data.items.find((i) => i.id === state.selected);
    if (!item) return emptyView(ctx);
    return item.dir === "in" ? incomingView(ctx, item) : outgoingView(ctx, item);
  })();
  return [notice, body];
}

function emptyView(ctx) {
  return h("section", { class: "panel empty" },
    h("h2", {}, "Nothing selected"),
    h("p", { class: "muted" }, "Requests arrive here as a decision card: the situation, the choices, and what each one changes."),
    h("ol", { class: "journey", "aria-label": "How a request goes" }, ["Ask", "Handed back if a part is missing", "The assistant fills it in", "You approve", "The answer comes back, quotes checked"].map((t, i) => h("li", {}, h("b", {}, String(i + 1)), t))),
    h("div", { class: "buttons" }, btn("Try an example request", { class: "primary", onClick: ctx.example }), btn("Open a link", { onClick: () => ctx.go("link") }), btn("Write a request", { onClick: () => ctx.go("compose") })));
}

// ---- a request that came in: the decision card ------------------------------------------------------------

function checklist(ctx, item, checks) {
  const lines = [];
  const add = (ok, text) => lines.push(h("li", { class: ok === true ? "ok" : ok === false ? "bad" : "info" }, h("i", { "aria-hidden": "true" }, ok === true ? "✓" : ok === false ? "!" : "·"), text));
  if (item.flags?.length) add(false, `The request itself holds ${item.flags.map((f) => f.label).join(", ")}.`);
  if (!item.card_check?.ok) add(false, "The card sent with this request has gaps. Decide with care.");
  if (!checks) add(null, "No draft yet. You can decide without one.");
  else {
    const ev = checks.evidence;
    const said = checks.textQuotes?.items ?? [];
    const personal = checks.privacy.length + (checks.quotePrivacy?.length ?? 0);
    add(!checks.locked || ev.canComplete, ev.items.length ? `${ev.okCount} of ${ev.items.length} quotes are in the request.` : "The draft has no evidence yet.");
    if (said.length) add(checks.textQuotes.badCount === 0, `${checks.textQuotes.okCount} of ${said.length} ${said.length === 1 ? "passage" : "passages"} in quotation marks in the text ${said.length === 1 ? "is" : "are"} in the request.`);
    add(personal === 0, personal ? `${plural(personal, "personal detail")} in the draft${checks.quotePrivacy?.length ? ", some in a quote" : ""}.` : "No personal details.");
    add(checks.inner.length === 0, checks.inner.length ? `${plural(checks.inner.length, "line")} that sound like the assistant talking to itself.` : "No stray thoughts.");
    add(checks.claims.length === 0, checks.claims.length ? `${plural(checks.claims.length, "claim")} that work is finished.` : "No claim that work is finished.");
  }
  const v = item.verification;
  if (v) {
    const stale = item.draft && v.draft_version < item.draft.version;
    const done = v.items.filter((x) => x.status === "done").length;
    add(stale ? false : done === v.items.length, stale ? "The check is older than the draft." : `Checked by the second assistant: ${done} of ${v.items.length} asks covered.`);
  }
  return h("ul", { class: "checks", "aria-label": "Checks" }, lines);
}

function optionBlock(ctx, item, o, i, extras) {
  const rec = item.request.card.recommendation;
  const isRec = rec?.option === o.id;
  const chosen = extras.chosen === o.id;
  return h("div", { class: `option${isRec ? " rec" : ""}${chosen ? " chosen" : ""}` },
    h("span", { class: "letter", "aria-hidden": "true" }, LETTER(i)),
    h("div", {}, h("p", { class: "option-title" }, o.title, isRec ? h("span", { class: "badge" }, "Recommended") : null, chosen ? h("span", { class: "badge badge-chosen" }, `✓ ${extras.chosenLabel ?? "Chosen"}`) : null),
      h("p", { class: "option-changes" }, o.changes),
      extras.differences?.[o.id] ? h("p", { class: "option-diff" }, `How it differs: ${extras.differences[o.id]}`) : null,
      isRec ? h("p", { class: "option-why" }, rec.why, extras.reason_for_you ? h("span", {}, ` For you: ${extras.reason_for_you}`) : null) : null));
}

function draftBlock(ctx, item, checks) {
  const d = item.draft;
  if (!d) return null;
  return h("details", { class: "fold draft-fold", open: true, id: "evidence" },
    h("summary", {}, `Draft reply to ${item.request.from.name}`),
    h("p", { class: "muted" }, checks.locked ? "Choosing is paused until its quotes match the request." : "This goes back with your choice."),
    h("p", { class: "draft-text" }, d.text || "(no text)"),
    d.review_hint ? h("p", { class: "muted" }, `Look at first: ${d.review_hint}`) : null,
    h("ul", { class: "quotes" }, checks.evidence.items.map((e, i) => {
      const personal = (checks.quotePrivacy ?? []).some((f) => f.quote === i);
      return h("li", { class: e.ok && !personal ? "ok" : "bad" }, h("i", { "aria-hidden": "true" }, e.ok && !personal ? "✓" : "!"),
        h("q", {}, clip(e.text, 160)), h("span", { class: "muted" }, (e.ok ? ` from ${e.source === "request" ? "the request" : e.source.replace("attachment:", "")}` : ` ${evidenceReasonText[e.reason] ?? "Not found."}`) + (personal ? " It holds a personal detail." : "")));
    }), (checks.textQuotes?.items ?? []).filter((x) => !x.ok).map((x) => h("li", { class: "bad" }, h("i", { "aria-hidden": "true" }, "!"), h("q", {}, clip(x.text, 160)), h("span", { class: "muted" }, " In the text, and not in the request.")))),
    item.verification ? h("ul", { class: "coverage" }, item.verification.items.map((x) => h("li", { class: x.status }, h("b", {}, { done: "Covered", partial: "Partly", not_done: "Not covered" }[x.status]), ` ${x.ask}`, x.note ? h("span", { class: "muted" }, ` ${x.note}`) : null))) : null,
    ctx.canEditDraft(item) ? draftEditor(ctx, item) : null);
}

function draftEditor(ctx, item) {
  const area = h("textarea", { rows: "3", "aria-label": "Edit the draft" }, item.draft.text);
  return h("div", { class: "edit" }, area, h("div", { class: "buttons" },
    btn("Save my edit", { onClick: () => ctx.act(() => ctx.desk.editDraft(item.id, { text: area.value }, ctx.PERSON), "Draft saved.") }),
    btn("Remove the draft", { class: "link", onClick: () => ctx.act(() => ctx.desk.editDraft(item.id, { text: "", evidence: [] }, ctx.PERSON), "Draft removed. You can decide without it.") })));
}

function materialBlock(item, id = null) {
  const r = item.request;
  return h("details", { class: "fold", id }, h("summary", {}, `Material · ${plural(r.attachments.length + 1, "text")}`),
    h("h4", {}, "The request"), h("p", { class: "material" }, r.text),
    r.attachments.map((a) => [h("h4", {}, a.name), h("p", { class: "material" }, a.text)]));
}

function undecidedBlock(ctx, item) {
  const tag = item.view.pending_tag;
  const need = {
    unclear_situation: ["Say it in one plain sentence", "situation_plain", "textarea"],
    options_similar: ["How does each choice differ from the others?", "differences", "multi"],
    weak_reason: ["Why does the recommendation fit you?", "reason_for_you", "textarea"],
    missing_info: ["What have you already looked at?", "already_checked", "textarea"],
  }[tag];
  const inputs = need[2] === "multi" ? item.request.card.options.map((o) => h("label", {}, `${o.title}`, h("input", { type: "text", "data-opt": o.id }))) : [h("textarea", { rows: "2", "aria-label": need[0] })];
  const save = () => {
    const extras = {};
    if (need[2] === "multi") extras.differences = Object.fromEntries([...document.querySelectorAll("[data-opt]")].map((el) => [el.dataset.opt, el.value]));
    else extras[need[1]] = need[1] === "already_checked" ? inputs[0].value.split(/\n|;/).map((s) => s.trim()).filter(Boolean) : inputs[0].value;
    return ctx.act(() => ctx.desk.updateView(item.id, extras, ctx.PERSON), "Card remade.");
  };
  return h("div", { class: "pending", role: "status" },
    h("p", {}, h("b", {}, `The card is being remade: ${TAGS[tag].toLowerCase()}.`), " The assistant adds the missing part. Or add it yourself."),
    h("div", { class: "edit" }, h("p", { class: "muted" }, need[0]), inputs, btn("Add it myself", { onClick: save })));
}

/** Where a quote came from, in the words a person uses. */
const sourceName = (id) => (id === "request" ? "The request" : String(id).replace(/^(attachment|reference):/, ""));

/** A quote the checks stopped, next to the line of the material that says the most like it. */
function mismatch(e, fix) {
  const right = e.closest
    ? [h("small", {}, `${sourceName(e.closest.source)} says`), h("q", {}, clip(e.closest.line, 240))]
    : [h("small", {}, "The request says"), h("span", { class: "muted" }, e.reason === "not_in_source" ? "Nothing close to this in the request or its attachments." : (evidenceReasonText[e.reason] ?? "Nothing to compare."))];
  return h("div", { class: "mismatch-item" },
    h("div", { class: "mismatch" }, h("div", { class: "side bad" }, h("small", {}, "The draft quotes"), h("q", {}, clip(e.text, 200))), h("div", { class: "side" }, right)),
    // The way forward in front is the one that keeps the quote true: the request's own line. With no close line, dropping the quote is the only way.
    fix ? h("div", { class: "buttons fix" },
      e.closest ? btn(`Use ${e.closest.source === "request" ? "the request's" : `${sourceName(e.closest.source)}'s`} line`, { class: "primary", onClick: fix.use }) : btn(fix.dropLabel ?? "Drop this quote", { class: "primary", onClick: fix.drop })) : null);
}

/**
 * The bar with the choice buttons. It sits under the options. While choosing is open it stays at the bottom of
 * a phone screen and is only as tall as the buttons; while choosing is paused it stays in the page, with the
 * reason and the two lines to compare, so nothing is covered.
 */
function decideBar(ctx, item, checks) {
  const note = h("input", { type: "text", maxlength: "280", "aria-label": "A note for the reply (optional)", placeholder: "A note with your choice (optional)" });
  const override = h("input", { type: "text", maxlength: "200", placeholder: "Why send it anyway?", "aria-label": "Why send it anyway", hidden: true });
  const warn = h("p", { class: "muted", hidden: true });
  const choose = (o) => async () => {
    const r = await ctx.desk.chooseOption(item.id, o.id, ctx.PERSON, { note: note.value, override_reason: override.value, elapsed_ms: ctx.timer.read(item.id) });
    if (r.ok) { ctx.after(item, "decided"); toast(`Chosen: ${o.title}.`); return ctx.refresh(); }
    warn.hidden = false;
    warn.textContent = r.message;
    if (r.reason === "warnings") override.hidden = false;
  };
  const pending = Boolean(item.view.pending_tag);
  const locked = Boolean(checks?.locked);
  const stopped = (checks?.evidence.items ?? []).filter((e) => !e.ok);
  const said = (checks?.textQuotes?.items ?? []).filter((x) => !x.ok);
  const bad = checks?.evidence.badCount ?? 0;
  const editable = ctx.canEditDraft(item);
  const remove = editable ? btn("Remove the draft and decide without it", { class: "link", onClick: () => ctx.act(() => ctx.desk.editDraft(item.id, { text: "", evidence: [] }, ctx.PERSON), "Draft removed. You can decide without it.") }) : null;
  const editText = editable ? btn("Edit the draft text", { class: "link", onClick: () => { const box = document.querySelector('textarea[aria-label="Edit the draft"]'); box?.scrollIntoView({ block: "center" }); box?.focus(); } }) : null;
  // A quote the checks stopped can be set right where it stands: the request's own line in its place, or the quote dropped.
  const changeQuotes = (change, said) => ctx.act(() => ctx.desk.editDraft(item.id, { evidence: change(item.draft.evidence) }, ctx.PERSON), said);
  const fixFor = (e) => {
    const at = checks.evidence.items.indexOf(e);
    if (!editable || at < 0) return null;
    return {
      use: () => changeQuotes((list) => list.map((x, k) => (k === at ? { ...x, source: e.closest.source, text: e.closest.line } : x)), "The quote now says what the request says."),
      drop: () => changeQuotes((list) => list.filter((_, k) => k !== at), "The quote is dropped from the draft."),
    };
  };
  const dropStopped = editable && stopped.some((e) => e.closest)
    ? btn(stopped.length === 1 ? "Drop this quote" : `Drop the ${stopped.length} stopped quotes`, { class: "link", onClick: () => changeQuotes((list) => list.filter((_, k) => checks.evidence.items[k]?.ok), "The stopped quotes are dropped from the draft.") }) : null;
  // A passage in quotation marks in the text is set right in the text itself: the request's line in its place, or the person's own edit.
  const editInPlace = () => { const box = document.querySelector('textarea[aria-label="Edit the draft"]'); box?.scrollIntoView({ block: "center" }); box?.focus(); };
  const saidFixFor = (x) => (editable ? {
    use: () => ctx.act(() => ctx.desk.editDraft(item.id, { text: item.draft.text.replace(x.raw, () => x.raw.replace(x.text, () => x.closest.line)) }, ctx.PERSON), "The text now quotes what the request says."),
    drop: editInPlace, dropLabel: "Edit the draft text",
  } : null);
  const others = [dropStopped, editText, remove].filter(Boolean);
  const stop = locked
    ? h("div", { class: "stop", role: "status" },
      h("p", {}, h("b", {}, "Choosing is paused. "), checks.evidence.items.length === 0 ? "The draft has no evidence yet. " : "",
        bad ? `${bad === 1 ? "A quote" : `${bad} quotes`} in the draft ${bad === 1 ? "is" : "are"} not in the request. ` : "",
        said.length ? `${said.length === 1 ? "A passage" : `${said.length} passages`} in quotation marks in the text ${said.length === 1 ? "is" : "are"} not in the request. ` : ""),
      stopped.length || said.length ? h("div", { class: "mismatches" }, [...stopped.map((e) => mismatch(e, fixFor(e))), ...said.map((x) => mismatch(x, saidFixFor(x)))].slice(0, 3)) : null,
      others.length ? h("details", { class: "fold small other" }, h("summary", {}, "Other ways forward"), h("div", { class: "buttons" }, others)) : null)
    : pending ? h("p", { class: "stop", role: "status" }, h("b", {}, "Choosing is paused. "), "The card is being remade. The assistant adds the missing part, or add it yourself below.") : null;
  return [
    pending || locked ? null : h("details", { class: "fold small note-fold" }, h("summary", {}, "Add a note"), note),
    h("section", { class: `decide-bar${pending || locked ? " is-paused" : ""}`, "aria-label": "Decide" }, stop,
      pending || locked ? null : h("p", { class: "bar-caption" }, h("span", { class: "wide-only" }, `Choosing prepares your reply to ${item.request.from.name}. Nothing leaves until you copy its link.`), h("span", { class: "narrow-only" }, "Prepares your reply. Nothing is sent yet.")),
      override, warn,
      h("div", { class: "choices" }, item.request.card.options.map((o, i) => btn(`Choose ${LETTER(i)} · ${o.title}`, { class: "choice", disabled: pending || locked, onClick: choose(o) })))),
  ];
}

/** The other ways out of a card: ask for help, say it is unclear, or decline. */
function moreBlock(ctx, item, prepare) {
  const tagButtons = Object.entries(TAGS).map(([tag, label]) => btn(label, { class: "tag", onClick: async () => { await ctx.act(() => ctx.desk.cantDecide(item.id, tag, ctx.PERSON), null); ctx.say(`The card “${item.request.title}” (request ${item.id}) is unclear: ${label.toLowerCase()}. Remake it, then tell me it is ready.`); } }));
  const reason = h("input", { type: "text", maxlength: "300", placeholder: "Why? The sender will read this.", "aria-label": "Reason for declining" });
  return h("div", { class: "more" }, prepare,
    h("details", { class: "fold small", id: "cant-decide" }, h("summary", {}, "I can't decide yet"), h("div", { class: "tags" }, tagButtons)),
    h("details", { class: "fold small" }, h("summary", {}, "Decline"), h("div", { class: "edit" }, reason, btn("Decline with this reason", { onClick: () => ctx.act(() => ctx.desk.decline(item.id, reason.value, ctx.PERSON), "Declined.", item) }))));
}

function linkRow(ctx, label, getLink, released, how) {
  const out = h("input", { type: "text", readOnly: true, "aria-label": label, value: "…" });
  getLink().then((l) => { out.value = l.link; out.dataset.length = String(l.link.length); });
  return h("div", { class: "linkbox" }, out,
    btn("Copy link", { class: "primary", onClick: async () => { const l = await getLink(); const done = await how(l, "link"); if (done !== false) { await copyText(l.link); toast("Link copied. Pass it on yourself."); ctx.refresh(); } } }),
    btn("Save file", { onClick: async () => { const l = await getLink(); const done = await how(l, "file"); if (done !== false) { download("request.handoff.json", l.file); toast("File saved."); ctx.refresh(); } } }));
}

/** What the reply says, line by line, so the person sees exactly what leaves. */
function goesOut(item) {
  const p = item.reply_out?.payload;
  if (!p) return null;
  const chosen = item.request.card.options.find((o) => o.id === p.choice);
  const line = (label, text) => (text ? h("li", {}, h("b", {}, label), text) : null);
  return h("ul", { class: "goes", "aria-label": "What the reply says" },
    line(p.status === "declined" ? "Answer" : "Choice", p.status === "declined" ? "Declined" : chosen?.title ?? p.choice),
    line("Note", p.note), line("Reason", p.reason), line("Result", p.result),
    p.evidence?.length ? line("Quotes", `${p.evidence.length} from the request`) : null);
}

/** Open and bring into view a part of the page. On a phone the evidence, "I can't decide yet" and the later list sit far down, so the card has one row that goes to each. */
function reveal(selector) {
  const el = document.querySelector(selector);
  if (!el) return;
  if (el.tagName === "DETAILS") el.open = true;
  el.scrollIntoView({ block: "start", behavior: "auto" });
}
function jumpRow(ctx, item) {
  const later = ctx.data.plan.later.length;
  return h("nav", { class: "jump", "aria-label": "Go to" },
    btn("Evidence", { class: "link", onClick: () => reveal("#evidence") }),
    btn("Decide later", { class: "link", onClick: () => reveal("#cant-decide") }),
    later && ctx.state.tab === "tonight" ? btn(`Later · ${later}`, { class: "link", onClick: () => reveal("#rail .later") }) : null);
}

function incomingView(ctx, item) {
  const r = item.request;
  const card = r.card;
  const tz = ctx.OWNER.tz;
  const checks = item.draft ? runChecks({ text: item.draft.text, evidence: item.draft.evidence, status: "accepted", sources: sourcesFor(r, ctx.desk.settings.references ?? []), privateWords: ctx.desk.settings.private_words ?? [] }) : null;
  const extras = item.view.extras ?? {};
  const open = ["new", "accepted"].includes(item.status);
  ctx.timer.start(item.id, open ? () => ctx.desk.openCard(item.id, ctx.PERSON) : null);
  const head = h("header", { class: "card-head" }, h("div", { class: "head-row" }, chip(item, checks?.locked), h("span", { class: "muted" }, `From ${r.from.name} · `, h("span", { class: "wide-only" }, `received ${when(item.received_at, tz)} · `), `${card.due ? `due ${when(card.due, tz)}` : "no date"}${r.fields?.before_review ? " · due before your review" : ""}`)), h("h2", {}, r.title));
  const situation = h("p", { class: "situation" }, extras.situation_plain ?? card.situation);
  const checked = extras.already_checked?.length ? h("p", { class: "muted" }, `Already looked at: ${extras.already_checked.join("; ")}`) : null;
  const decidedWith = ["done", "declined"].includes(item.status) ? item.reply_out?.payload?.choice : null;
  const options = h("div", { class: "options" }, card.options.map((o, i) => optionBlock(ctx, item, o, i, { ...extras, chosen: decidedWith, chosenLabel: "Your choice" })));
  const late = h("p", { class: "late" }, h("b", {}, "If this is late: "), card.if_late);
  const prepare = open && !item.draft ? btn("Get help preparing", { onClick: async () => { if (item.status === "new") await ctx.desk.accept(item.id, ctx.PERSON); ctx.say(`Prepare an answer to “${item.request.title}” (request ${item.id}).`); } }) : null;
  if (item.status === "approved") return h("section", { class: "panel card" }, head, situation, h("div", { class: "ready" }, inFlow(item, 2), h("h3", {}, `Reply ready: ${card.options.find((o) => o.id === item.approval.option)?.title ?? "your reply"}`),
    goesOut(item),
    h("p", { class: "muted" }, `Fingerprint ${item.reply_out.fp.slice(0, 8)}. It reaches ${r.from.name} only when you pass the link on.`),
    linkRow(ctx, "Reply link", () => ctx.desk.getReplyLink(item.id), false, (l, how) => ctx.desk.releaseReply(item.id, ctx.PERSON, how).then((x) => (x.ok ? x : (toast(x.message), false)))),
    h("div", { class: "buttons" }, btn("Undo my choice", { onClick: () => ctx.act(() => ctx.desk.undoReply(item.id, ctx.PERSON), "Undone. Nothing left this desk.") }))));
  if (["done", "declined"].includes(item.status)) {
    const out = item.reply_out?.payload;
    return h("section", { class: "panel card" }, head, situation,
      h("div", { class: "ready" }, inFlow(item, 3), h("h3", {}, item.status === "declined" ? "You declined" : `You chose ${card.options.find((o) => o.id === out?.choice)?.title ?? ""}`),
        goesOut(item),
        linkRow(ctx, "Reply link", () => ctx.desk.getReplyLink(item.id), true, (l, how) => ctx.desk.releaseReply(item.id, ctx.PERSON, how)),
        h("div", { class: "buttons" }, btn("Send a correction", { onClick: () => ctx.act(() => ctx.desk.startCorrection(item.id, ctx.PERSON), "The first reply stays in the log. Decide again.") }))),
      options, materialBlock(item));
  }
  // When the checks have stopped the draft, that comes first: what is wrong, the two lines to compare, and the way out.
  const bar = decideBar(ctx, item, checks);
  const stopped = Boolean(checks?.locked);
  return h("section", { class: "panel card" }, head, situation, stopped ? bar : null, checked, options, late, jumpRow(ctx, item), draftBlock(ctx, item, checks), stopped ? null : bar, moreBlock(ctx, item, prepare),
    item.view.pending_tag ? undecidedBlock(ctx, item) : null, checklist(ctx, item, checks), materialBlock(item, item.draft ? null : "evidence"));
}

// ---- a request that went out ---------------------------------------------------------------------------

function requestBody(ctx, item) {
  const r = item.request;
  const waiting = item.status === "staged";
  const reply = item.reply_in?.payload;
  const extras = reply?.status === "done" ? { chosen: reply.choice, chosenLabel: `${r.to.name}'s choice` } : {};
  return [h("p", { class: "situation" }, r.card.situation),
    h("div", { class: "options" }, r.card.options.map((o, i) => optionBlock(ctx, { request: r }, o, i, extras))),
    h("p", { class: "late" }, h("b", {}, "If this is late: "), r.card.if_late),
    h("details", { class: "fold", open: waiting }, h("summary", {}, `Exactly what goes out · ${plural(r.attachments.length + 1, "text")}`), h("h4", {}, "Request"), h("p", { class: "material" }, r.text), r.attachments.map((a) => [h("h4", {}, a.name), h("p", { class: "material" }, a.text)]))];
}

function outgoingView(ctx, item) {
  const r = item.request;
  const tz = ctx.OWNER.tz;
  const head = h("header", { class: "card-head" }, h("div", { class: "head-row" }, chip(item), h("span", { class: "muted" }, `To ${r.to.name} · ${r.card.due ? `due ${when(r.card.due, tz)}` : "no date"} · fingerprint ${item.req_fp.slice(0, 8)}`)), h("h2", {}, r.title));
  const reply = item.reply_in?.payload;
  let tail = null;
  if (item.status === "staged") {
    const why = h("input", { type: "text", maxlength: "200", placeholder: "Why send it anyway?", "aria-label": "Why send it anyway" });
    tail = h("div", { class: "ready" }, outFlow(1), h("h3", {}, "Read it, then approve"),
      h("p", { class: "muted" }, `This is exactly what ${r.to.name} will receive. Approving lets you copy a link, and you pass it on yourself.`),
      item.privacy.length ? h("p", { class: "notice notice-bad" }, `It holds ${item.privacy.map((f) => f.label).join(", ")}. Take it out, or say why it should go.`, why) : null,
      h("div", { class: "buttons" }, btn("Approve", { class: "primary", onClick: async () => { const x = await ctx.desk.approveOutgoing(item.id, ctx.PERSON, { override_reason: why.value }); if (!x.ok) return toast(x.message); toast("Approved. Copy the link when you are ready."); ctx.refresh(); } }), btn("Discard", { onClick: () => ctx.act(() => ctx.desk.discardOutgoing(item.id, ctx.PERSON), "Discarded.") })));
  } else if (!reply && ["approved", "sent"].includes(item.status)) {
    tail = h("div", { class: "ready" }, outFlow(item.status === "approved" ? 2 : 3), h("h3", {}, item.status === "approved" ? "Approved. The link is not copied yet" : `${item.release?.how === "file" ? "File saved" : "Link copied"}. Waiting for ${r.to.name}'s answer`),
      linkRow(ctx, "Request link", () => ctx.desk.getOutgoingLink(item.id), item.status === "sent", (l, how) => ctx.desk.releaseOutgoing(item.id, ctx.PERSON, how)),
      item.status === "approved" ? h("div", { class: "buttons" }, btn("Undo approval", { onClick: () => ctx.act(() => ctx.desk.undoOutgoing(item.id, ctx.PERSON), "Undone. Nothing left this desk.") })) : h("p", { class: "muted" }, `This desk cannot see whether ${r.to.name} got it; passing it on is yours. When ${r.to.name} answers, open the reply link here.`));
  } else if (reply) {
    const out = reply.status === "done" ? r.card.options.find((o) => o.id === reply.choice) : null;
    tail = h("div", { class: "ready" }, outFlow(item.reply_in.flagged ? 3 : 4), h("h3", {}, reply.status === "done" ? `${r.to.name} chose ${out?.title ?? reply.choice}` : `${r.to.name} declined`),
      reply.note ? h("p", {}, reply.note) : null, reply.reason ? h("p", {}, reply.reason) : null, reply.result ? h("p", { class: "draft-text" }, reply.result) : null,
      item.reply_in.checks?.text_quotes?.badCount ? h("ul", { class: "quotes" }, item.reply_in.checks.text_quotes.items.filter((e) => !e.ok).map((e) => h("li", { class: "bad" }, h("i", { "aria-hidden": "true" }, "!"), h("q", {}, clip(e.text, 160)), h("span", { class: "muted" }, " in the reply's text, not found in your request")))) : null,
      item.reply_in.checks ? h("ul", { class: "quotes" }, item.reply_in.checks.evidence.items.map((e) => h("li", { class: e.ok ? "ok" : "bad" }, h("i", { "aria-hidden": "true" }, e.ok ? "✓" : "!"), h("q", {}, clip(e.text, 160)), h("span", { class: "muted" }, e.ok ? " found in your request" : " not found in your request")))) : null,
      item.reply_in.checks?.unchecked?.length ? h("ul", { class: "quotes" }, item.reply_in.checks.unchecked.map((e) => h("li", { class: "info" }, h("i", { "aria-hidden": "true" }, "·"), h("q", {}, clip(e.text, 160)), h("span", { class: "muted" }, ` from ${r.to.name}'s own notes, not checked here`)))) : null,
      item.reply_in.flagged ? h("p", { class: "notice notice-bad" }, item.reply_in.checks?.why === "nothing_checked" ? "The reply says something, but none of its quotes could be checked against your request, so this is not marked as answered." : item.reply_in.checks?.why === "bad_text_quote" ? "A passage in quotation marks in the reply's text is not in your request, so this is not marked as answered." : "Some quotes are not in your request, so this is not marked as answered.") : null,
      item.reply_in.flagged ? h("p", { class: "muted" }, `Ask ${r.to.name} for a corrected reply and open its link here with Open a link.`) : null);
  }
  // What goes out is read first, and the approval comes after it, at the bottom.
  return h("section", { class: "panel card" }, head, ...(item.status === "staged" ? [requestBody(ctx, item), tail] : [tail, requestBody(ctx, item)]));
}

// ---- writing a request -----------------------------------------------------------------------------------

function composeView(ctx) {
  const { desk, OWNER, PEERS, data } = ctx;
  const c = data.compose;
  const peer = PEERS.find((p) => p.id === c.to_id) ?? PEERS[0];
  const rows = [0, 1, 2, 3].map((i) => c.card.options[i] ?? { id: "abcd"[i], title: "", changes: "" });
  const f = {};
  const field = (key, label, el) => h("label", { class: "field" }, h("span", {}, label), (f[key] = el));
  const dueInput = h("input", { type: "datetime-local", value: toLocalInput(c.card.due, OWNER.tz), "aria-label": "Due" });
  const recs = rows.map((o, i) => h("input", { type: "radio", name: "rec", value: o.id, checked: c.card.recommendation.option === o.id, "aria-label": `Recommend ${LETTER(i)}` }));
  const titles = rows.map((o, i) => h("input", { type: "text", maxlength: "60", value: o.title, placeholder: `Choice ${LETTER(i)}`, "aria-label": `Choice ${LETTER(i)} title` }));
  const changes = rows.map((o, i) => h("input", { type: "text", maxlength: "140", value: o.changes, placeholder: "What changes if chosen", "aria-label": `Choice ${LETTER(i)} changes` }));
  const collect = () => {
    const options = rows.map((o, i) => ({ id: o.id, title: titles[i].value, changes: changes[i].value })).filter((o) => o.title.trim() || o.changes.trim());
    const rec = recs.find((r) => r.checked)?.value ?? "";
    return { to_id: peer.id, title: f.title.value, text: f.text.value, done_when: f.done_when.value, card: { situation: f.situation.value, options, recommendation: { option: rec, why: f.why.value }, due: fromLocalInput(dueInput.value, OWNER.tz), if_late: f.if_late.value } };
  };
  const status = h("p", { class: "muted" });
  const showGaps = (cmp) => {
    const g = desk.composeGaps({ ...cmp, to_id: cmp.to_id ?? peer.id });
    status.className = g.missing.length || g.problems.length ? "muted" : "muted ok";
    status.textContent = g.missing.length || g.problems.length ? `Still needed: ${[...g.missing, ...g.problems].join(", ")}.` : "The card is complete.";
  };
  showGaps(c);
  const save = async () => {
    const r = await desk.saveCompose(collect(), ctx.PERSON);
    if (!r.ok) return toast(r.message);
    ctx.state.composeSeen = r.compose.version; // our own edit: the screen is already right
    showGaps(r.compose);
  };
  const form = h("form", { class: "compose", onSubmit: (e) => e.preventDefault(), onChange: save },
    field("title", "Title", h("input", { type: "text", maxlength: "140", value: c.title })),
    field("text", "The request, in plain words", h("textarea", { rows: "4", maxlength: "4000" }, c.text)),
    field("situation", "The situation in one sentence", h("input", { type: "text", maxlength: "120", value: c.card.situation })),
    h("fieldset", {}, h("legend", {}, "Two to four choices, and the one you recommend"), rows.map((o, i) => h("div", { class: "optrow" }, recs[i], h("span", { class: "letter" }, LETTER(i)), titles[i], changes[i]))),
    field("why", "Why you recommend it", h("input", { type: "text", maxlength: "160", value: c.card.recommendation.why })),
    h("div", { class: "two" }, h("label", { class: "field" }, h("span", {}, `An answer is needed by (${OWNER.tz})`), dueInput), field("if_late", "What stops if it is late", h("input", { type: "text", maxlength: "160", value: c.card.if_late }))),
    field("done_when", "You can call it answered when", h("input", { type: "text", maxlength: "200", value: c.done_when })));
  const fileInput = h("input", { type: "file", accept: ".txt,.md,.csv,.json,text/*", "aria-label": "Add a text file", onChange: async (e) => {
    for (const file of e.target.files) { if (file.size > MAX_ATTACHMENT_BYTES) { toast(`${file.name} is too big to add.`); continue; } const r = await desk.addAttachment({ name: file.name, mime: file.type || "text/plain", text: await file.text() }, ctx.PERSON); if (!r.ok) toast(r.message); }
    ctx.refresh();
  } });
  const attach = h("div", { class: "attach" }, h("h3", {}, "Material"), c.attachments.length ? h("ul", {}, c.attachments.map((a) => h("li", {}, `${a.name} · ${a.text.length.toLocaleString("en")} characters `, btn("Remove", { class: "link", onClick: async () => { await desk.removeAttachment(a.name, ctx.PERSON); ctx.refresh(); } })))) : h("p", { class: "muted" }, "Text files the answer can quote. Only you can add them."), fileInput);
  const keep = h("input", { type: "checkbox", id: "keepdue" });
  const prepare = async () => {
    await save();
    const args = await desk.composeArgs();
    const intake = { owner: { name: peer.name, id: peer.id, origin: peer.origin }, review: ctx.REVIEW, require: ["done_when"] };
    const r = await prepareHandoff({ ...args, due_choice: keep.checked ? "flag" : undefined }, intake, { now: new Date() });
    if (!r.ok) { ctx.state.notice = { tone: "bad", text: r.ask }; return ctx.render(); }
    const staged = await desk.stageOutgoing({ payload: r.payload, hash: r.hash }, ctx.PERSON);
    await desk.clearCompose(ctx.PERSON);
    ctx.state.notice = { tone: "ok", text: r.receipt.review.text };
    ctx.select(staged.item.id);
  };
  return h("section", { class: "panel" }, h("h2", {}, `A request for ${peer.name}`),
    h("p", { class: "muted" }, "One card in one shape. The assistant can write it from what you tell it, or you can fill it in here."), form, attach, status,
    h("label", { class: "check" }, keep, " Keep the due time even if it is before the next review"),
    h("div", { class: "buttons" },
      btn(`Prepare with ${peer.name}'s desk`, { class: "primary", onClick: async () => { await save(); ctx.say(`Prepare the request I wrote for ${peer.name}'s desk and put it in my approval queue.`); } }),
      btn("Prepare without the assistant", { onClick: prepare }),
      btn("Fill in an example", { class: "link", onClick: async () => { const x = exampleFields(exampleDue(new Date(), OWNER.tz, fromLocalInput)); await desk.saveCompose({ to_id: peer.id, title: x.title, text: x.text, done_when: x.done_when, card: x.card }, ctx.PERSON); for (const a of x.attachments) await desk.addAttachment(a, ctx.PERSON); ctx.refresh(); } }),
      btn("Clear", { class: "link", onClick: async () => { await desk.clearCompose(ctx.PERSON); ctx.refresh(); } })));
}

// ---- opening a link ---------------------------------------------------------------------------------------

function linkView(ctx) {
  const box = h("textarea", { rows: "4", placeholder: "Paste a link or the text of a saved file", "aria-label": "A link or a saved file" });
  const file = h("input", { type: "file", accept: ".json,.txt,application/json", "aria-label": "Choose a saved file", onChange: async (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > MAX_FILE_BYTES) return toast("That file is too big to be a request or a reply."); await ctx.open(await f.text(), true); } });
  return h("section", { class: "panel" }, h("h2", {}, "Open a link"),
    h("p", { class: "muted" }, "A request or a reply, sent to you as a link or a file. Nothing is added unless the whole thing arrived."), box,
    h("div", { class: "buttons" }, btn("Open", { class: "primary", onClick: () => ctx.open(box.value, false) }), file));
}

// ---- activity ---------------------------------------------------------------------------------------------

function activityView(ctx) {
  const { data, OWNER } = ctx;
  const m = data.metrics;
  const titleOf = new Map(data.items.map((i) => [i.id, i.request.title]));
  const who = (a) => (a.kind === "human" ? `${a.name} (you)` : a.kind === "agent" ? `${a.name} assistant` : "the desk");
  return h("section", { class: "panel" }, h("h2", {}, "Activity"),
    h("p", { class: data.intact.ok ? "muted ok" : "notice notice-bad" }, data.intact.ok ? `The log is intact: ${plural(data.ledger.length, "line")}, each tied to the one before.` : `The log was changed at line ${data.intact.seq}.`),
    h("p", { class: "muted" }, m.decided ? `Cards decided at the first showing: ${m.one_go} of ${m.decided}. Median time: ${m.median_seconds ?? "–"} s. Asked again: ${m.reasks}.` : "No card decided yet."),
    h("ol", { class: "ledger" }, [...data.ledger].reverse().slice(0, 150).map((e) => h("li", {}, h("time", {}, clock(e.at, OWNER.tz)), h("span", { class: `who who-${e.actor.kind}` }, who(e.actor)), h("span", {}, ENTRY_TEXT[e.type] ?? e.type), e.item ? h("span", { class: "muted" }, clip(titleOf.get(e.item) ?? e.item, 48)) : null))),
    h("div", { class: "buttons" }, btn("Download a backup", { onClick: async () => { download(`${OWNER.key}-desk-backup.json`, JSON.stringify(await ctx.desk.exportAll())); } }),
      h("label", { class: "filebtn" }, "Restore a backup", h("input", { type: "file", accept: ".json", onChange: async (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > MAX_BACKUP_BYTES) return toast("That is too big to be a backup file."); let b = null; try { b = JSON.parse(await f.text()); } catch { return toast("That is not a backup file."); } const r = await ctx.desk.importAll(b, ctx.PERSON); toast(r.ok ? "Backup restored." : r.message); ctx.refresh(); } }))));
}

// ---- settings ---------------------------------------------------------------------------------------------

function settingsView(ctx) {
  const { desk, OWNER, REVIEW } = ctx;
  const minutes = h("input", { type: "number", min: "5", max: "120", step: "5", value: String(desk.settings.review.minutes), "aria-label": "Minutes for the review" });
  const words = h("textarea", { rows: "3", placeholder: "One per line: names or words that must never leave this desk", "aria-label": "Private words" }, (desk.settings.private_words ?? []).join("\n"));
  return h("section", { class: "panel" }, h("h2", {}, "Settings"),
    h("p", {}, h("b", {}, "Review hours "), `${REVIEW.time} every day (${REVIEW.tz}). Requests that arrive after ${REVIEW.cutoff} wait for the next one. Senders are told these hours.`),
    h("label", { class: "field" }, h("span", {}, "Minutes you give the review"), minutes),
    h("label", { class: "field" }, h("span", {}, "Private words"), words),
    h("div", { class: "buttons" }, btn("Save", { class: "primary", onClick: () => ctx.act(() => desk.setSettings({ review: { minutes: Math.max(5, Number(minutes.value) || 15) }, private_words: words.value.split("\n").map((s) => s.trim()).filter(Boolean) }, ctx.PERSON), "Saved.") })),
    h("p", { class: "muted" }, `This desk lives in this browser (${OWNER.origin}). The model key stays in the assistant's settings on this page. Build ${ctx.BUILD.commit}.`));
}
