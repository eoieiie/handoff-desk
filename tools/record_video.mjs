// Records the demo video of the desks: real browser footage of the built desks on their own local
// addresses, with English subtitles burned into the page. No music, no voice. The assistant is the
// scripted model (its name shows in the page's model line), so no key and no network model is used.
//   bash: node tools/build_sites.mjs --out tmp/dist_4761 --ada-origin http://127.0.0.1:4761 --ben-origin http://localhost:4762
//         E2E_PORT_BASE=4761 DESK_DIST=tmp/dist_4761 E2E_MODEL_NAME=scripted-assistant VIDEO_OUT=<folder> node tools/record_video.mjs
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { startHarness, until, loadPlaywright, KEY, ROOT, OUTSIDE_LOOK } from "../tests/e2e/harness.mjs";
import { startFakeModel } from "../tests/e2e/fake_model.mjs";
import { scripted, mode } from "../tests/e2e/script.mjs";

const DIST = path.resolve(process.env.DESK_DIST ?? path.join(ROOT, "dist"));
const OUT = path.resolve(process.env.VIDEO_OUT ?? path.join(ROOT, "tmp", "video"));
const BASE = Number(process.env.E2E_PORT_BASE ?? 4761);
const OUTSIDE_PORT = BASE + 8;
const REFERENCE = path.resolve(ROOT, "..", "참고", "agentic-web");
const SRC = path.join(REFERENCE, "examples", "harbor_tours_agentified");
await fs.mkdir(OUT, { recursive: true });

// What the outside site's own assistant does (the same script as the outside-caller check).
const text = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
function outsideRespond(body) {
  const msgs = body.messages ?? [];
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const turn = msgs.slice(lastUser + 1);
  const names = new Map();
  for (const m of turn) for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function?.name);
  const results = turn.filter((m) => m.role === "tool").map((m) => ({ name: m.name ?? names.get(m.tool_call_id), content: text(m) }));
  const system = text(msgs.find((m) => m.role === "system"));
  if (system.includes("public intake of Ada's desk")) {
    const read = results.find((r) => r.name === "website_intake_rules");
    if (!read) return { toolCalls: [{ name: "website_intake_rules", args: {} }] };
    const i = read.content.indexOf("{");
    let reviews = ""; try { const v = JSON.parse(read.content.slice(i)); reviews = (v?.result ?? v)?.reviews ?? ""; } catch { /* none */ }
    return { content: reviews || "Ada's desk answered." };
  }
  const asked = results.find((r) => r.name === "ask_ada");
  if (!asked) return { toolCalls: [{ name: "ask_ada", args: { request: "What does Ada accept, and when does Ada look at requests?" } }] };
  let answer = asked.content;
  try { const v = JSON.parse(asked.content); answer = v.text ?? v.result ?? answer; } catch { /* as is */ }
  return { content: `Ada's desk says: ${String(answer).slice(0, 300)}` };
}
const isOutside = (body) => /Marrow Point|public intake of Ada's desk/.test(text((body.messages ?? []).find((m) => m.role === "system")));
const respond = (body) => (isOutside(body) ? outsideRespond(body) : scripted(body));

// The outside site: the reference example site, only its partner list points at Ada.
const work = await fs.mkdtemp(path.join(ROOT, "tmp", "video-site-"));
const site = path.join(work, "site");
await fs.cp(SRC, site, { recursive: true });
const ADA = `http://127.0.0.1:${BASE}`;
const manifestFile = path.join(site, "agent-manifest.json");
const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
manifest.allowed_peers = [ADA];
await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2));
const networkFile = path.join(site, manifest.networks[0].hocon);
const network = JSON.parse(await fs.readFile(networkFile, "utf8"));
const front = network.tools.find((a) => a.name === manifest.networks[0].front_man);
front.tools = front.tools.filter((x) => !String(x).startsWith("http")).concat(`${ADA}/ask_ada`);
network.link_labels = { [`${ADA}/ask_ada`]: "Ada's Desk" };
await fs.writeFile(networkFile, JSON.stringify(network, null, 2));

const h = await startHarness({ dist: DIST, respond });
const outside = spawn(process.execPath, [path.join(ROOT, "tools/official/serve_site.mjs"), site, "--host", "127.0.0.1", "--port", String(OUTSIDE_PORT)], { stdio: "ignore" });
await until(async () => fetch(`http://127.0.0.1:${OUTSIDE_PORT}/agent-manifest.json`).then((r) => r.ok, () => false), { ms: 15000, what: "outside site" });

const ctx = await h.browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: OUT, size: { width: 1280, height: 720 } } });
const T0 = Date.now();
const sec = () => (Date.now() - T0) / 1000;
const ada = await h.open("ada", { context: ctx });
const page = ada.page;
// ---- subtitles: black letters on a white strip at the bottom; the desk is laid out above the strip, so no
// button, field or toast the video uses sits under the words. The strip takes pointer events, so a click on
// something under it makes the browser scroll that thing up into view first.
const CAP = 76;
let caption = "", capAt = "bottom";
const paint = async () => {
  await page.evaluate(({ t, at, cap }) => {
    let el = document.getElementById("__cap");
    if (!t) { el?.remove(); return; }
    if (!el) {
      el = document.createElement("div"); el.id = "__cap";
      document.body.appendChild(el);
    }
    const place = at === "top" ? `top:0;padding:12px 60px;` : `bottom:0;height:${cap}px;padding:0 60px;`;
    const css = `position:fixed;left:0;right:0;${place}box-sizing:border-box;display:flex;align-items:center;justify-content:center;z-index:2147483647;background:#fff;text-align:center;font:600 24px/1.3 Inter,system-ui,sans-serif;color:#000`;
    if (el.dataset.css !== css) { el.style.cssText = css; el.dataset.css = css; }
    if (el.textContent !== t) el.textContent = t;
  }, { t: caption, at: capAt, cap: CAP }).catch(() => {});
};
const painter = setInterval(paint, 200);
const setCaption = async (t) => { caption = t; await paint(); };
const words = (s) => s.split(/\s+/).filter(Boolean).length;

/** One scene: its sentences are shown in turn across its time; `act` does the clicking meanwhile; the scene ends at `end` seconds. */
async function scene(name, start, end, sentences, act) {
  const total = sentences.reduce((n, s) => n + words(s), 0);
  const span = end - Math.max(start, sec()) - 0.3;
  let at = Math.max(start, sec());
  const shower = (async () => {
    for (const s of sentences) {
      await setCaption(s);
      at += span * words(s) / total;
      const wait = at - sec();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000));
    }
  })();
  const t1 = sec();
  try { await act(); } catch (e) { console.log(`scene ${name} action failed: ${String(e.message).slice(0, 200)}`); console.log(await page.evaluate(async () => JSON.stringify((await window.__desk.desk.listItems()).map((i) => [i.dir, i.status, i.id]))).catch((x) => String(x))); process.exitCode = 1; }
  await shower;
  const wait = end - sec();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000));
  await page.screenshot({ path: path.join(OUT, `scene-${name}.png`) }).catch(() => {});
  console.log(`scene ${name}: started ${t1.toFixed(1)}s, ended ${sec().toFixed(1)}s (planned ${end}s)`);
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const chat = async (msg) => { await page.locator("#ns-input").fill(msg); await page.locator("#ns-send").click(); };
const ready = () => page.waitForSelector("html[data-ready='true']", { timeout: 20000 });
// A pointer that is visible in the recording: a ring in the desk's blue that follows each click.
await page.addInitScript(() => {
  addEventListener("click", (e) => {
    const d = document.createElement("div");
    d.style.cssText = `position:fixed;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border:3px solid #2f5bea;border-radius:50%;z-index:2147483646;pointer-events:none;transition:opacity .6s,transform .6s`;
    document.body.appendChild(d);
    requestAnimationFrame(() => { d.style.opacity = "0"; d.style.transform = "scale(1.6)"; });
    setTimeout(() => d.remove(), 700);
  }, true);
});
// The desk is laid out above the caption strip: side panels, the choice bar, toasts and the chat end where it starts.
await page.addInitScript((cap) => {
  const css = `:root{--cap:${cap}px} html{scroll-padding-bottom:var(--cap)} body{padding-bottom:var(--cap)}
.rail,.assistant{height:calc(100vh - var(--top) - var(--cap)) !important}
.decide-bar{bottom:var(--cap) !important}
.toast{bottom:calc(var(--cap) + 16px) !important}
.assistant #agent-app.ns-composed-app [data-ns-slot="chat"]{height:calc(100vh - var(--cap) - 236px) !important}`;
  const add = () => { if (document.getElementById("__capcss")) return; const st = document.createElement("style"); st.id = "__capcss"; st.textContent = css; (document.head || document.documentElement).appendChild(st); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add); else add();
}, CAP);
await page.reload(); await ready();

let link = "", reply = "";

// 0:00-0:17 the card
await scene("1-card", 0, 17, ["When someone else's assistant sends you a request, you usually have to ask back before you can decide.", "Here every ask arrives as one card: the situation, the choices, the reason for the recommendation, the deadline."], async () => {
  await pause(1500);
  await page.getByRole("button", { name: "Try an example request" }).click();
  await page.getByText("Harbor Hall").first().waitFor();
  await pause(5000);
  await page.mouse.wheel(0, 260); await pause(3500);
  await page.evaluate(() => window.scrollTo(0, 0));
  // The example card stays on screen; the desk is emptied for the next scene so Ada's own request starts clean.
  await page.evaluate(async () => { for (const d of await indexedDB.databases()) indexedDB.deleteDatabase(d.name); });
});

// 0:17-0:33 Ada's assistant prepares the request
await scene("2-prepare", 17, 33, ["Ada's assistant calls Ben's public intake network, under the open agentic web spec.", "Ben's rules run on his origin, and her words never pass through the model. Nothing has left yet."], async () => {
  await page.goto("about:blank"); await pause(600);
  await page.goto(h.urls.ada); await ready();
  await page.locator("#top").getByRole("button", { name: "Write a request" }).click();
  await page.getByRole("button", { name: "Fill in an example" }).click();
  await until(async () => (await page.locator(".compose input[type='text']").first().inputValue()).length > 0, { what: "form" });
  const dw = page.getByLabel("You can call it answered when"); await dw.fill(""); await dw.blur();
  await until(async () => (await page.evaluate(async () => (await window.__desk.desk.getCompose()).done_when)) === "", { what: "field emptied" });
  await pause(800);
  await chat("Prepare the request I wrote for Ben's desk and put it in my approval queue.");
  const card = page.locator(".ns-consent").last();
  await card.waitFor({ timeout: 40000 });
  await pause(1800);
  await card.getByRole("button", { name: /always allow/i }).first().click();
  await until(async () => /handed the request back/.test(await page.locator("#ns-msgs").innerText()), { ms: 40000, what: "hand-back" });
  await pause(1200);
  await chat("Prepare the request again. It counts as answered when we can book one venue.");
  await until(async () => page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "out" && i.status === "staged")?.id), { ms: 60000, what: "a staged request" });
  await page.getByRole("heading", { name: "Read it, then approve" }).waitFor();
});

// 0:33-0:46 approve, copy, a cut link and the whole link
await scene("3-approve", 33, 46, ["Ada approves and passes the link on herself.", "One line keeps count, and a link cut off in a chat is refused, with how much arrived."], async () => {
  await page.getByRole("button", { name: "Approve" }).click();
  link = await until(async () => { const v = await page.locator("input[aria-label='Request link']").inputValue().catch(() => ""); return v.startsWith("http") ? v : ""; }, { what: "link" });
  await pause(1200);
  await page.getByRole("button", { name: "Copy link" }).click();
  await until(async () => /Link copied, delivery unconfirmed/.test(await page.locator("#stage").innerText()), { what: "copied label" });
  await pause(2500);
  await page.goto(h.urls.ben); await ready();
  await page.locator("#top").getByRole("button", { name: "Open a link" }).click();
  const box = page.getByRole("textbox", { name: /link or a saved file/i });
  await box.fill(link.slice(0, Math.floor(link.length * 0.6)));
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByText(/characters arrived/).waitFor();
  await pause(3000);
  await box.fill(link);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("heading", { name: /Example: pick a venue/ }).waitFor();
});

// 0:46-0:58 Ben sends the card back
await scene("4-remake", 46, 58, ["Ben can send a card back.", "A second assistant remakes that part, and the desk counts it as a failed question."], async () => {
  await pause(1500);
  await page.getByText("I can't decide yet").click();
  await page.getByRole("button", { name: "The choices look the same" }).click();
  await page.getByText(/How it differs:/).first().waitFor({ timeout: 60000 });
  await pause(2500);
});

// 0:58-1:14 the draft and the made-up quote
await scene("5-draft", 58, 74, ["Code checks each quote against the request.", "A quote that is not there pauses the buttons, and one tap puts the request's own line in its place."], async () => {
  mode.worker = "fabricate";
  await page.getByRole("button", { name: "Get help preparing" }).click();
  await page.getByRole("button", { name: "Use hall-quote.txt's line" }).waitFor({ timeout: 60000 });
  await pause(4000);
  await page.getByText("Other ways forward").click().catch(() => {});
  await pause(2500);
  await page.getByRole("button", { name: "Use hall-quote.txt's line" }).click();
  await pause(1500);
});

// 1:14-1:26 Ben decides
await scene("6-decide", 74, 86, ["Ben reads the reply, then decides with one tap.", "The approval is tied to the exact text he saw."], async () => {
  mode.worker = "honest";
  await pause(1500);
  await page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  reply = await until(async () => { const v = await page.locator("input[aria-label='Reply link']").inputValue().catch(() => ""); return v.startsWith("http") ? v : ""; }, { what: "reply link" });
  await pause(2500);
  await page.getByRole("button", { name: "Copy link" }).click().catch(() => {});
  await pause(1500);
});

// 1:26-1:34 Ada sees the answer
await scene("7-answered", 86, 94, ["Ada's desk verifies the reply and marks it answered."], async () => {
  await page.goto(reply); await ready();
  await page.getByText(/chose Harbor Hall/).first().waitFor({ timeout: 30000 });
  await pause(2000);
});

// 1:34-1:44 an outside site calls Ada's intake
capAt = "top";
await scene("8-outside", 94, 104, ["Another site can call Ada's intake: its visitor allows it, and the answer comes from Ada's own bridge."], async () => {
  await page.goto(`http://127.0.0.1:${OUTSIDE_PORT}/`);
  await page.locator("#ns-input").waitFor({ timeout: 20000 });
  // Only the chat is shown: the outside site's own page is hidden.
  await page.addStyleTag({ content: "img, svg, [class*='avatar'], [class*='logo']{visibility:hidden !important}" }).catch(() => {});
  // Its warm paper, amber card and orange ring in our white and grey; its navy buttons stay.
  await page.addStyleTag({ content: OUTSIDE_LOOK }).catch(() => {});
  // The other site's own name and greeting are not shown: only the chat with Ada's desk is.
  await page.evaluate(() => {
    const fix = () => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const hide = [];
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = n.textContent;
        if (/Marrow Point Harbor Tours Assistant/.test(t) && n.parentElement) n.textContent = t.replace(/Marrow Point Harbor Tours Assistant/g, "Another site's assistant");
        if (/I can check our trips|Tidewhistle|real LLM|AI model settings|Developer|Marrow Point/.test(t) && n.parentElement && !/^__cap$/.test(n.parentElement.id)) hide.push(n.parentElement);
      }
      for (const el of hide) { if (/Another site/.test(el.textContent)) continue; const box = el.closest("button,.ns-msg,span,div") ?? el; box.style.visibility = "hidden"; }
    };
    fix(); new MutationObserver(fix).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await chat("Ask Ada's desk what it accepts and when it looks at requests.");
  const card = page.locator(".ns-consent").last();
  await card.waitFor({ timeout: 40000 });
  await pause(1500);
  await card.getByRole("button", { name: /allow/i }).first().click();
  await until(async () => /21:00/.test((await page.locator(".ns-msg.bot").allInnerTexts().catch(() => [])).join("\n")), { ms: 60000, what: "answer" });
  await pause(1500);
});

// 1:44-1:54 the log, the key, the close
capAt = "bottom";
await scene("9-close", 104, 114, ["Every action is in a hash-chained log, and your key stays in your browser.", "Agents ask once. People decide once."], async () => {
  await page.goto(h.urls.ada); await ready();
  await page.locator("#top").getByRole("button", { name: "Activity" }).click();
  await page.getByText(/The log is intact/).waitFor();
  await pause(2800);
  await page.locator("#top").getByRole("button", { name: "Settings" }).click();
  await pause(2800);
  await page.evaluate(() => {
    const d = document.createElement("div");
    d.style.cssText = "position:fixed;inset:0;z-index:2147483645;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;font:700 56px Inter,system-ui,sans-serif;color:#111";
    const css = getComputedStyle(document.documentElement); const mark = (css.getPropertyValue("--mark") || css.getPropertyValue("--accent")).trim() || "#2f5bea";
    d.innerHTML = `<div style='width:96px;height:96px;margin-bottom:26px;border-radius:24px;background:${mark} url(&quot;data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 26 26%27%3E%3Crect x=%275%27 y=%278%27 width=%2710%27 height=%2712%27 rx=%272.2%27 fill=%27%23fff%27 fill-opacity=%27.5%27/%3E%3Crect x=%2711%27 y=%275%27 width=%2710%27 height=%2712%27 rx=%272.2%27 fill=%27%23fff%27/%3E%3Cpath d=%27M14 11h4.2m-1.7-1.8 1.8 1.8-1.8 1.8%27 stroke=%27${mark.replace("#", "%23")}%27 stroke-width=%271.6%27 fill=%27none%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27/%3E%3C/svg%3E&quot;) center/100% no-repeat'></div><div>Handoff Desk</div><div style='font:500 28px Inter,system-ui,sans-serif;margin-top:18px;color:#444'>Agents ask once. People decide once.</div>`;
    document.body.appendChild(d);
  });
  await pause(2800);
});

clearInterval(painter);
const total = sec();
const video = page.video();
await ctx.close();
const file = await video.path();
await fs.copyFile(file, path.join(OUT, "demo_subtitled.webm"));
console.log(`recorded ${total.toFixed(1)}s -> ${path.join(OUT, "demo_subtitled.webm")}; key leaks: ${h.leaks.length}; page errors: ${ada.problems.filter((p) => /pageerror/.test(p)).length}`);
await h.close(); try { outside.kill("SIGKILL"); } catch { /* gone */ }
await fs.rm(work, { recursive: true, force: true });
process.exit(process.exitCode ?? 0);
