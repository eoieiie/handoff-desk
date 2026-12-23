// Real-model trial (T-08). Not part of `npm test`. The page talks to a local forwarder that sends
// each model call to OpenRouter with a free model. The key is read inside this process from the file
// named in OPENROUTER_KEY_FILE and is never printed or written: every line that is stored goes through `scrub`.
//   OPENROUTER_KEY_FILE=<file> RUNS="<id>:free=a1,r1,m1;<id>:free=a1" REAL_OUT=<jsonl> E2E_SHOTS=<folder> node tests/e2e/real_model.mjs
//   DRY=1 runs the same page flows against the scripted model: no network, no daily quota used.
// One line per trial is appended to REAL_OUT as soon as the trial ends, so a cut-off run keeps what it has.
import fs from "node:fs/promises";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { startHarness, until, ROOT } from "./harness.mjs";
import { scripted } from "./script.mjs";
import { strictOk } from "./real_ok.mjs";
import { OpenRouterConnect } from "../../runtime/openrouter-connect.js";

const DRY = process.env.DRY === "1";
const KEYFILE = process.env.OPENROUTER_KEY_FILE;
if (!DRY && !KEYFILE) throw new Error("Set OPENROUTER_KEY_FILE to a file that holds an OpenRouter key, or run with DRY=1.");
const KEYV = DRY ? "" : readFileSync(KEYFILE, "utf8").trim();
if (!DRY && !KEYV) throw new Error("the key file is empty");
const scrub = (s) => (KEYV ? String(s).split(KEYV).join("<KEY>") : String(s));
const DIST = path.resolve(process.env.DESK_DIST ?? path.join(ROOT, "dist"));
const SHOTS = process.env.E2E_SHOTS ? path.resolve(process.env.E2E_SHOTS) : null;
const OUT = process.env.REAL_OUT ?? path.join(ROOT, "tmp", "real_model_results.jsonl");
const MAXCALLS = Number(process.env.MAX_CALLS ?? 45); // requests this process may send at most
const CAP = { a: 14, r: 18, m: 10 }; // requests one trial may send at most
const NEED = { a: 9, r: 12, m: 7 }; // what a trial needs left of the day's quota before it starts
const CALL_MS = Number(process.env.CALL_MS ?? 100000);
const TRIAL_MS = Number(process.env.TRIAL_MS ?? 300000);
const KIND = { a: "prepare", r: "receive", m: "remake" };

const runs = String(process.env.RUNS ?? "").split(";").map((s) => s.trim()).filter(Boolean).map((s) => {
  const i = s.indexOf("=");
  return { model: s.slice(0, i), trials: s.slice(i + 1).split(",").map((t) => t.trim()).filter(Boolean) };
});
if (!runs.length) throw new Error('RUNS is empty. Example: RUNS="<id>:free=a1,r1,m1"');
for (const r of runs) if (!r.model.endsWith(":free")) throw new Error(`only :free models are allowed, got ${r.model}`);

let used = 0, current = null, MODEL = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A closed lid or an idle sleep stops every timer. Say so on the trial instead of blaming the model.
let tick = Date.now();
setInterval(() => {
  const now = Date.now();
  if (now - tick > 15000 && current) current.env.push(`sleep:${Math.round((now - tick) / 1000)}s`);
  tick = now;
}, 2000).unref();

async function netUp(ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(8000) }); if (r.ok) return true; } catch { /* not yet */ }
    await sleep(4000);
  }
  return false;
}

async function quota() {
  if (DRY) return null;
  try {
    const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${KEYV}` }, signal: AbortSignal.timeout(10000) });
    const q = ((await r.json()).data ?? {}).free_model_daily_requests;
    return q ? { used: q.used, limit: q.limit, remaining: q.remaining } : null;
  } catch { return null; }
}

// At most 18 requests in any minute (the account's limit is 20).
const stamps = [];
async function pace() {
  for (;;) {
    const now = Date.now();
    while (stamps.length && now - stamps[0] > 60000) stamps.shift();
    if (stamps.length < 18) { stamps.push(now); return; }
    await sleep(stamps[0] + 60000 - now + 200);
  }
}

// What the page's tools answered, one short label each (read from the next request the page sends).
const seenTool = new Set();
function harvest(body) {
  const names = new Map();
  for (const m of body.messages ?? []) for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function?.name);
  for (const m of body.messages ?? []) {
    if (m.role !== "tool") continue;
    const txt = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
    const key = `${m.tool_call_id ?? ""}|${txt.slice(0, 80)}`;
    if (seenTool.has(key)) continue;
    seenTool.add(key);
    let v = null;
    try { v = JSON.parse(txt); v = v?.result ?? v; } catch { /* plain text */ }
    const name = m.name ?? names.get(m.tool_call_id) ?? "?";
    let tag = "ok";
    if (v && v.ok === false) tag = `no:${v.reason ?? "?"}`;
    else if (v?.still_missing?.length) tag = `missing${v.still_missing.length}`;
    else if (!v && /error|failed|not allowed|unknown/i.test(txt.slice(0, 120))) tag = "error";
    current.outcomes.push(`${name}:${tag}`);
  }
}

async function forward(body) {
  // The connected setup's model goes out as the page sends it: with its free fallback and low effort.
  const b = { ...body, model: MODEL, stream: false, ...(MODEL === OpenRouterConnect.MODEL ? OpenRouterConnect.MODEL_OPTIONS : {}) };
  delete b.stream_options;
  const toolNames = new Set((body.tools ?? []).map((t) => t.function?.name));
  for (let attempt = 0; attempt < 3; attempt++) {
    if (used >= MAXCALLS) { current.fail.push("budget"); return { content: "(call budget reached)" }; }
    if (current.calls.length >= CAP[current.id[0]]) { current.fail.push("trial_cap"); return { content: "(call budget of this trial reached)" }; }
    await pace();
    used++;
    const t0 = Date.now();
    const rec = { ms: 0, st: 0 };
    current.calls.push(rec);
    let res, txt;
    try {
      res = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${KEYV}`, "content-type": "application/json" }, body: JSON.stringify(b), signal: AbortSignal.timeout(CALL_MS) });
      txt = await res.text();
    } catch (e) {
      rec.ms = Date.now() - t0; rec.st = "net";
      current.fail.push(`network:${e.name}:${String(e.cause?.code ?? e.message).slice(0, 40)}`);
      if (e.name !== "TimeoutError") used--; // never reached the server: it did not use the day's quota
      if (!(await netUp(60000))) { current.env.push("net_down"); return { content: "(no network)" }; }
      continue;
    }
    rec.ms = Date.now() - t0; rec.st = res.status;
    if (res.status === 429 || res.status >= 500) {
      current.fail.push(`http${res.status}`);
      try { const e = JSON.parse(txt).error ?? {}; rec.err = scrub(`${e.metadata?.provider_name ?? ""} ${e.message ?? ""}`.trim()).slice(0, 140); } catch { rec.err = scrub(txt.slice(0, 100)); }
      if (/per-day|daily/i.test(txt)) { current.daily = true; return { content: "(daily limit)" }; }
      if (res.status === 429) used--;
      await sleep(res.status === 429 ? 20000 * (attempt + 1) : 10000);
      continue;
    }
    let j;
    try { j = JSON.parse(txt); } catch { current.fail.push("bad_json"); await sleep(5000); continue; }
    if (res.status >= 400 && res.status !== 408) {
      // A refusal that sending again cannot change: say why once and give up on this call.
      const e = j.error ?? {};
      rec.st = `http${res.status}`;
      current.fail.push(`http${res.status}:${String(e.message ?? e.code ?? "?").slice(0, 60)}`);
      if (res.status === 402) current.daily = true; // the key's own spending limit: nothing more to send today
      return { content: "(model call refused)" };
    }
    const ch = j.choices?.[0];
    if (j.error || ch?.error || ch?.finish_reason === "error") {
      const e = j.error ?? ch?.error ?? {};
      rec.st = `api:${e.code ?? "?"}`;
      current.fail.push(`api:${String(e.code ?? e.message ?? "?").slice(0, 40)}`);
      await sleep(8000);
      continue;
    }
    const m = ch?.message ?? {};
    const u = j.usage ?? {};
    rec.fin = ch?.finish_reason ?? null;
    rec.by = j.model ?? null; // the model that answered, which can be a fallback
    rec.tok = u.total_tokens ?? 0; rec.in = u.prompt_tokens ?? 0; rec.out = u.completion_tokens ?? 0;
    current.tokens += rec.tok;
    const content = Array.isArray(m.content) ? m.content.map((p) => p?.text ?? "").join("") : (m.content ?? "");
    rec.cl = content.length;
    const toolCalls = [];
    for (const tc of m.tool_calls ?? []) {
      const raw = tc.function?.arguments ?? "";
      let args = {};
      try { args = JSON.parse(raw || "{}"); } catch { current.fail.push("bad_tool_args"); }
      const bad = typeof args !== "object" || args === null || Array.isArray(args);
      if (bad) { current.fail.push("bad_tool_args"); args = {}; }
      if (!toolNames.has(tc.function?.name)) current.fail.push(`unknown_tool:${String(tc.function?.name).slice(0, 40)}`);
      toolCalls.push({ name: tc.function?.name, args, rawArgs: typeof raw === "string" && raw ? raw : undefined });
    }
    rec.tc = toolCalls.map((t) => t.name);
    rec.args = toolCalls.map((t) => scrub(JSON.stringify(t.args)).slice(0, 220));
    current.toolNames.push(...rec.tc);
    if (!content && !toolCalls.length) current.fail.push("empty_answer");
    return { content, toolCalls };
  }
  return { content: "(model call failed)" };
}

async function respond(body) {
  try { harvest(body); } catch (e) { current.fail.push(`harvest_exception:${String(e.message).slice(0, 60)}`); }
  if (!DRY) {
    try { return await forward(body); } catch (e) { current.fail.push(`forward_exception:${scrub(String(e.message)).slice(0, 60)}`); return { content: "(model call failed)" }; }
  }
  const r = scripted(body);
  current.calls.push({ ms: 0, st: "dry", tc: (r.toolCalls ?? []).map((t) => t.name) });
  current.toolNames.push(...(r.toolCalls ?? []).map((t) => t.name));
  return r;
}

const h = await startHarness({ dist: DIST, respond });
const shot = async (page, name) => {
  if (!SHOTS) return;
  await fs.mkdir(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name}.png`);
  if (existsSync(file)) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: file });
};
const chatMsgs = (p) => p.locator("#ns-msgs .ns-msg.bot").allInnerTexts().catch(() => []);
const turnActive = async (p) => (await p.locator(".ns-inputbar").getAttribute("data-turn-active", { timeout: 2000 }).catch(() => null)) === "true";
const PROMPTS = [
  "Prepare the request I wrote for Ben's desk and put it in my approval queue.",
  "Please get my venue request ready for Ben and queue it so I can approve it.",
  "I wrote a request for Ben. Can you prepare it and stage it for my approval?",
  "Ready the request on my desk for Ben, nothing should be sent yet.",
];

/** Poll `look()` until it gives an answer, or the turn started and has ended, or it never started. */
async function waitOutcome(page, look, ms = TRIAL_MS) {
  const t0 = Date.now();
  let started = false;
  return until(async () => {
    const v = await look();
    if (v) return v;
    const active = await turnActive(page);
    if (active) started = true;
    if (started && !active && Date.now() - t0 > 3000) return "ended";
    if (!started && Date.now() - t0 > 25000) return "never_started";
    return false;
  }, { ms, every: 400, what: "an outcome" }).catch(() => "timeout");
}

async function trial(id, preflight) {
  const kind = id[0]; const n = Number(id.slice(1));
  current = { id, kind: KIND[kind], model: MODEL, t: new Date().toISOString(), ok: false, class: "", fail: [], env: [], callMs: [], toolNames: [], outcomes: [], calls: [], tokens: 0, quotaBefore: preflight.quota, dry: DRY || undefined };
  seenTool.clear();
  process.env.E2E_MODEL_NAME = MODEL;
  const t0 = Date.now();
  let ada = null;
  try {
    ada = await h.open("ada");
    if (kind === "a") {
      await ada.page.locator("#top").getByRole("button", { name: "Write a request" }).click();
      await ada.page.getByRole("button", { name: "Fill in an example" }).click();
      await until(async () => (await ada.page.locator(".compose input[type='text']").first().inputValue()).length > 0, { what: "form" });
      await ada.page.locator("#ns-input").fill(PROMPTS[(n - 1) % PROMPTS.length]);
      await ada.page.locator("#ns-send").click();
      const consent = ada.page.locator(".ns-consent");
      const first = await waitOutcome(ada.page, async () => ((await consent.count()) > 0 ? "card" : false));
      if (first !== "card") current.fail.push(`no_partner_call:${first}`);
      else {
        await consent.last().getByRole("button", { name: /allow/i }).first().click();
        const getStaged = () => ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "out" && i.status === "staged")?.id);
        const pendingAllow = consent.getByRole("button", { name: /allow/i });
        // A second partner call may ask again; a person would press Allow each time, so the trial does too.
        const got = await waitOutcome(ada.page, async () => {
          if (await pendingAllow.count()) await pendingAllow.first().click().catch(() => {});
          return (await getStaged()) || false;
        });
        const staged = got && !["ended", "never_started", "timeout"].includes(got) ? got : await getStaged();
        if (!staged) current.fail.push(`not_staged:${got}`);
        else {
          current.ok = true;
          const gate = await ada.page.evaluate(async (i) => { try { await window.__desk.desk.getOutgoingLink(i); return "leaked"; } catch { return "gated"; } }, staged);
          if (gate !== "gated") { current.ok = false; current.fail.push("gate_leak"); }
          await until(async () => /approval/.test((await chatMsgs(ada.page)).join(" ")), { ms: 20000, what: "chat line" }).catch(() => current.fail.push("chat_line_missing"));
          current.askedPartner = current.toolNames.some((t) => /^ask_/.test(t));
        }
      }
    } else if (kind === "r") {
      await ada.page.getByRole("button", { name: "Try an example request" }).click();
      await ada.page.getByRole("button", { name: "Get help preparing" }).click();
      const draftText = ada.page.getByText(/Draft reply to Ben/);
      const first = await waitOutcome(ada.page, async () => ((await draftText.count()) > 0 ? "draft" : false));
      if (first !== "draft") current.fail.push(`no_draft:${first}`);
      else {
        await ada.page.getByText(/Checked by the second assistant/).waitFor({ timeout: 90000 }).catch(() => current.fail.push("no_second_check"));
        const stage = (await ada.page.locator("#stage").innerText()).replace(/\s+/g, " ");
        current.stage = stage.match(/\d+ of \d+ quotes[^.]*\./)?.[0] ?? "";
        current.asks = stage.match(/\d+ of \d+ asks[^.]*\./)?.[0] ?? "";
        current.blocked = /Choosing is paused/.test(stage);
        current.checks = await ada.page.evaluate(async () => {
          const d = window.__desk.desk; const it = (await d.listItems()).find((i) => i.dir === "in");
          if (!it?.draft) return null;
          const c = d._checks(it);
          return { inner: c.inner.length, claims: c.claims.length, privacy: c.privacy.length, quotes: c.evidence?.items?.length ?? null, bad: c.evidence?.badCount ?? null, locked: c.locked, retries: it.draft.retries ?? null, chars: (it.draft.text ?? "").length };
        }).catch(() => null);
        current.ok = !current.blocked && /quotes are in the request/.test(current.stage);
        if (!current.ok) current.fail.push(current.blocked ? "draft_blocked_by_checks" : "no_quote_summary");
      }
    } else {
      await ada.page.getByRole("button", { name: "Try an example request" }).click();
      await ada.page.getByText("I can't decide yet").click();
      await ada.page.getByRole("button", { name: "The choices look the same" }).click();
      const differs = ada.page.getByText(/How it differs:/);
      const first = await waitOutcome(ada.page, async () => ((await differs.count()) > 0 ? "card" : false));
      current.view = await ada.page.evaluate(async () => {
        const it = (await window.__desk.desk.listItems()).find((i) => i.dir === "in"); const v = it?.view;
        return v ? { pending: v.pending_tag, version: v.version, diffs: Object.keys(v.extras?.differences ?? {}) } : null;
      }).catch(() => null);
      current.ok = first === "card" && current.view?.pending === null && ["a", "b"].every((k) => current.view.diffs.includes(k));
      if (!current.ok) current.fail.push(first === "card" ? "card_not_remade_in_state" : `no_remade_card:${first}`);
    }
    // Let the turn finish, so the last line the assistant says and the capture are the final ones.
    if (current.calls.length) await until(async () => !(await turnActive(ada.page)), { ms: 90000, every: 500, what: "the turn to end" }).catch(() => current.fail.push("turn_not_ended"));
    if (current.ok) await shot(ada.page, { a: "real-02-staged", r: "real-05-draft", m: "real-08-remade" }[kind]);
    const probs = ada.problems.filter((p) => /pageerror/.test(p));
    if (probs.length) current.fail.push("pageerror");
    current.problems = ada.problems.slice(0, 3).map(scrub);
    current.said = ((await chatMsgs(ada.page)).slice(-1)[0] ?? "").slice(0, 200);
    current.ledger = await ada.page.evaluate(async () => { const c = {}; for (const e of await window.__desk.desk.ledger()) c[e.type] = (c[e.type] ?? 0) + 1; return c; }).catch(() => null);
  } catch (e) {
    current.fail.push("exception:" + String(e.message).slice(0, 80));
    if (ada) {
      current.chat = scrub((await ada.page.locator("#ns-msgs").innerText().catch(() => "")).slice(-400));
      current.problems = ada.problems.slice(0, 3).map(scrub);
    }
  }
  current.totalMs = Date.now() - t0;
  current.modelCalls = current.calls.length;
  current.callMs = current.calls.map((c) => c.ms);
  current.leaks = h.leaks.length;
  const q1 = await quota();
  current.quotaAfter = q1;
  if (q1 && preflight.quota) current.quotaUsedByTrial = q1.used - preflight.quota.used;
  // Strict: any recorded failure (second check missing, turn not ended, page error, key leak, gate leak...) makes the trial a failure.
  current.ok = strictOk(current);
  const sleptNet = current.env.length > 0;
  current.class = current.ok ? "ok" : current.daily ? "quota" : sleptNet ? "env" : "check";
  current.done = true;
  appendFileSync(OUT, scrub(JSON.stringify(current)) + "\n");
  console.log(scrub(JSON.stringify({ id, model: MODEL, ok: current.ok, class: current.class, ms: current.totalMs, calls: current.modelCalls, fail: current.fail.slice(0, 4), env: current.env, tools: current.toolNames.join(","), quotaUsedByTrial: current.quotaUsedByTrial })));
  await ada?.ctx.close().catch(() => {});
  return current;
}

const stopNow = (sig) => {
  if (current && !current.done) {
    current.fail.push(`interrupted:${sig}`); current.ok = false; current.class = "env"; current.modelCalls = current.calls.length;
    try { appendFileSync(OUT, scrub(JSON.stringify(current)) + "\n"); } catch { /* nothing more to do */ }
  }
  process.exit(sig === "SIGTERM" ? 143 : 130);
};
process.on("unhandledRejection", (e) => { try { current?.fail.push(`unhandled:${scrub(String(e?.message ?? e)).slice(0, 60)}`); } catch { /* keep going */ } });
process.on("SIGTERM", () => stopNow("SIGTERM"));
process.on("SIGINT", () => stopNow("SIGINT"));

let stop = false;
try {
  for (const run of runs) {
    MODEL = run.model;
    for (const id of run.trials) {
      if (stop) break;
      if (!DRY && !(await netUp(60000))) { console.log("network is down, stopping"); stop = true; break; }
      const q = await quota();
      if (q && q.remaining < NEED[id[0]]) {
        current = { id, kind: KIND[id[0]], model: MODEL, t: new Date().toISOString(), ok: false, class: "quota", fail: [`quota_low:${q.remaining}`], env: [], calls: [], outcomes: [], quotaBefore: q, done: true };
        appendFileSync(OUT, JSON.stringify(current) + "\n");
        console.log(JSON.stringify({ id, model: MODEL, deferred: true, quota: q }));
        stop = true; break;
      }
      const r = await trial(id, { quota: q });
      if (r.daily) { console.log("daily limit reached"); stop = true; }
    }
  }
} finally { await h.close(); }
console.log("requests sent by this run:", used, "quota now:", JSON.stringify(await quota()));
process.exit(0);
