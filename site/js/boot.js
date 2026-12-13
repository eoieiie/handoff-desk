// The page: loads the desk's data, draws the screens, and turns a person's clicks into desk calls.
// An agent's changes arrive through the desk's change event and are drawn the same way.
import { desk, ready, PERSON, OWNER, PEERS, REVIEW, BUILD } from "./desk-instance.js";
import { h, mount, toast, fromLocalInput } from "./dom.js";
import { topbar, rail, stage } from "./views.js";
import { exampleIncoming } from "./example.js";

const state = { tab: "tonight", view: "item", selected: null, notice: null, composeSeen: -1 };
let data = null;
const els = { top: null, rail: null, stage: null };

/** How long a card was in front of the person. Time with the tab hidden does not count (RVW-06). */
const timer = (() => {
  const seen = new Map();
  let current = null;
  const tick = () => {
    if (!current) return;
    const t = performance.now();
    if (document.visibilityState === "visible") current.ms += t - current.last;
    current.last = t;
  };
  document.addEventListener("visibilitychange", tick);
  return {
    start(id, onFirstShow) {
      tick();
      if (!seen.has(id)) { seen.set(id, { ms: 0, last: performance.now() }); onFirstShow?.(); }
      current = seen.get(id);
      current.last = performance.now();
    },
    read(id) { tick(); return Math.round(seen.get(id)?.ms ?? 0); },
  };
})();

const FINISHED = ["done", "declined", "discarded"];
/** The list tab where an item belongs, so selecting it shows it in its place. */
function tabFor(item, current) {
  if (item.dir === "out") return FINISHED.includes(item.status) ? "done" : item.status === "staged" ? "tonight" : "sent";
  if (FINISHED.includes(item.status)) return "done";
  return current === "tonight" && data?.plan.tonight.some((c) => c.id === item.id) ? "tonight" : "inbox";
}

/** What the screen shows for the desk's data, apart from the request being written. */
const signature = (d) => JSON.stringify(d.items.map((i) => [i.id, i.status, i.draft?.version ?? 0, i.verification?.draft_version ?? 0, i.view?.version ?? 1, i.reply_in ? 1 : 0, i.approval ? 1 : 0]));
let shown = "";

async function load() {
  const items = await desk.listItems();
  data = {
    items,
    plan: await desk.plan(),
    compose: await desk.getCompose(),
    metrics: await desk.metrics(),
    ledger: state.view === "activity" ? await desk.ledger() : [],
    intact: state.view === "activity" ? await desk.verifyLedger() : { ok: true },
  };
  if (state.selected && !items.some((i) => i.id === state.selected)) state.selected = null;
  // The list follows the request being read: once it is approved or sent, it is listed in its new place.
  const reading = items.find((i) => i.id === state.selected);
  if (reading && state.view === "item") state.tab = tabFor(reading, state.tab);
  if (!state.selected && state.view === "item") {
    const first = (state.tab === "tonight" ? data.plan.tonight.map((c) => c.id) : []).concat(items.filter((i) => ["new", "accepted", "staged", "approved"].includes(i.status)).map((i) => i.id))[0];
    if (first) state.selected = first;
  }
}

function render() {
  if (!data) return;
  shown = signature(data);
  mount(els.top, ...topbar(ctx));
  mount(els.rail, ...rail(ctx));
  mount(els.stage, ...stage(ctx));
  document.title = `${OWNER.name}'s desk${data.plan.tonight.length ? ` (${data.plan.tonight.length})` : ""}`;
}

async function refresh() {
  await load();
  render();
}

const typing = () => {
  const el = document.activeElement;
  return Boolean(el && els.stage.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== "button");
};

let queued = null;
let dirty = false;
const known = new Set();
function onDeskChanged() {
  clearTimeout(queued);
  queued = setTimeout(async () => {
    await load();
    // A request the assistant just staged: take the person to it, to read and approve.
    const fresh = data.items.find((i) => i.dir === "out" && i.status === "staged" && !known.has(i.id));
    data.items.forEach((i) => known.add(i.id));
    if (fresh && !typing()) {
      state.notice = { tone: "ok", text: `Prepared for ${fresh.request.to.name}. Read it, then approve it if it is right.` };
      state.selected = fresh.id; state.view = "item"; state.tab = "tonight";
    }
    // The person's own edits to the request being written are already on the screen.
    if (!fresh && state.view === "compose" && data.compose.version === state.composeSeen && signature(data) === shown) return;
    if (typing()) { dirty = true; return; }
    state.composeSeen = data.compose.version;
    render();
  }, 120);
}
document.addEventListener("focusout", () => setTimeout(() => { if (dirty && !typing()) { dirty = false; render(); } }, 60));

const ctx = {
  state, desk, PERSON, OWNER, PEERS, REVIEW, BUILD, timer,
  get data() { return data; },
  render, refresh,
  go(view) { state.view = view; if (view !== "item") state.notice = null; refresh(); },
  tab(tab) { state.tab = tab; state.view = "item"; state.selected = null; refresh(); },
  select(id) {
    state.selected = id; state.view = "item";
    const item = data.items.find((i) => i.id === id);
    if (item) state.tab = tabFor(item, state.tab);
    return refresh().then(() => { if (matchMedia("(max-width: 820px)").matches) els.stage.scrollIntoView({ block: "start" }); });
  },
  after() {},
  canEditDraft: (item) => ["new", "accepted"].includes(item.status),
  say(text) {
    if (state.notice?.more) state.notice = null; // the made-up example's note has done its work once the person starts
    if (!globalThis.AssistantMount?.say(text)) toast("The assistant is not connected. Add a model key in the assistant's settings, or do it by hand.");
    else document.querySelector("#assistant")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  },
  /** Run a desk call for a person's click, tell them what happened, and redraw. */
  async act(fn, success, item) {
    if (state.notice?.more) state.notice = null;
    try {
      const r = await fn();
      if (r && r.ok === false) toast(r.message ?? "That did not work.");
      else if (success) toast(success);
    } catch (error) {
      toast(error?.message ?? "That did not work.");
    }
    await refresh();
    return item;
  },
  async open(text, isFile) {
    const input = String(text ?? "").trim();
    if (!input) return toast("Paste a link first.");
    const r = isFile ? await desk.openFile(input) : await desk.openLink(input);
    if (!r.ok) { state.notice = { tone: "bad", text: r.message }; state.view = "link"; return refresh(); }
    state.notice = { tone: "ok", text: r.duplicate ? "That one is already here." : r.item.dir === "in" ? `A request from ${r.item.request.from.name} is here.` : `${r.item.request.to.name}'s reply is here.` };
    ctx.select(r.item.id);
  },
  async example() {
    const peer = PEERS[0];
    const r = await exampleIncoming({ owner: OWNER, peer, review: REVIEW, now: new Date(), tz: OWNER.tz, fromLocal: fromLocalInput });
    if (!r.ok) return toast(r.ask ?? "The example could not be made.");
    const opened = await desk.openLink(r.hash);
    state.notice = { tone: "ok", text: `A made-up example from ${peer.name}.`, more: "Try every step." };
    state.tab = "inbox";
    if (opened.ok) ctx.select(opened.item.id);
  },
};

async function start() {
  els.top = document.querySelector("#top");
  els.rail = document.querySelector("#rail");
  els.stage = document.querySelector("#stage");
  await ready;
  globalThis.addEventListener("desk-changed", onDeskChanged);
  globalThis.__desk = { desk, ctx, state };
  // A link opened from the address bar lands here: add it, then take it out of the address so it is not added twice.
  const openFromAddress = async () => {
    const r = await desk.openLink(location.hash);
    history.replaceState(null, "", location.pathname + location.search);
    if (!r.ok) { state.notice = { tone: "bad", text: r.message }; state.view = "link"; return; }
    state.notice = { tone: "ok", text: r.duplicate ? "That one is already here." : r.item.dir === "in" ? `A request from ${r.item.request.from.name} is here.` : `${r.item.request.to.name}'s reply is here.` };
    state.view = "item"; state.selected = r.item.id; state.tab = tabFor(r.item, state.tab);
  };
  if (location.hash.startsWith("#h=")) await openFromAddress();
  globalThis.addEventListener("hashchange", async () => { if (location.hash.startsWith("#h=")) { await openFromAddress(); await refresh(); } });
  await load();
  data.items.forEach((i) => known.add(i.id));
  state.composeSeen = data.compose.version;
  render();
  document.documentElement.dataset.ready = "true";
}

start().catch((error) => {
  console.error(error);
  document.querySelector("#stage")?.replaceChildren(h("p", { class: "notice notice-bad" }, "The desk could not start in this browser."));
});
