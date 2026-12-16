// An outside site calls Ada's intake. The caller is one of the reference repository's own example
// sites (Marrow Point Harbor Tours) on the reference runtime, unchanged: only its partner list is
// pointed at `ask_ada`. Nothing in the caller is ours, so this shows that another site's assistant
// can read Ada's public files across origins, get the visitor's consent, run Ada's intake network
// in its own page and answer from Ada's bridge.
//
//   node tools/build_sites.mjs --out dist && DESK_DIST=dist node --test tests/e2e/outside_caller.e2e.mjs
//
// The caller comes from the reference clone next to this repository, or from OUTSIDE_SITE_SRC.
// Without it the check says so and is skipped.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadPlaywright, until, KEY, ROOT, OUTSIDE_LOOK } from "./harness.mjs";
import { startFakeModel } from "./fake_model.mjs";

const DIST = path.resolve(process.env.DESK_DIST ?? path.join(ROOT, "dist"));
const REFERENCE = path.resolve(ROOT, "..", "참고", "agentic-web");
const SRC = path.resolve(process.env.OUTSIDE_SITE_SRC ?? path.join(REFERENCE, "examples", "harbor_tours_agentified"));
const REFERENCE_RUNTIME = path.join(REFERENCE, "skills", "agentify-website", "runtime");
const PORTS = { ada: 4741, model: 4743, outside: 4749 };
const ADA = `http://127.0.0.1:${PORTS.ada}`;
const OUTSIDE = `http://127.0.0.1:${PORTS.outside}`;
const ASK = `${ADA}/ask_ada`;
const step = (msg) => console.log(`  - ${msg}`);
const SHOTS = process.env.E2E_SHOTS ? path.resolve(process.env.E2E_SHOTS) : null;
const shot = async (page, name) => { if (SHOTS) { await fs.mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const exists = (p) => fs.stat(p).then(() => true, () => false);
const sha = async (file) => crypto.createHash("sha256").update(await fs.readFile(file)).digest("hex");

const text = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
function turnOf(body) {
  const msgs = body.messages ?? [];
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const turn = msgs.slice(lastUser + 1);
  const names = new Map();
  for (const m of turn) for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function?.name);
  const results = turn.filter((m) => m.role === "tool").map((m) => ({ name: m.name ?? names.get(m.tool_call_id), content: text(m) }));
  return { system: text(msgs.find((m) => m.role === "system")), results };
}
const reviewsOf = (content) => {
  const i = content.indexOf("{");
  try { const v = JSON.parse(content.slice(i)); return (v?.result ?? v)?.reviews ?? ""; } catch { return ""; }
};

/** The caller's model asks Ada's intake what it accepts. Ada's intake reads its own rules and answers from them. */
function respond(body) {
  const { system, results } = turnOf(body);
  if (system.includes("public intake of Ada's desk")) {
    const read = results.find((r) => r.name === "website_intake_rules");
    if (!read) return { toolCalls: [{ name: "website_intake_rules", args: {} }] };
    return { content: reviewsOf(read.content) || "Ada's desk answered, but not with its review hours." };
  }
  const asked = results.find((r) => r.name === "ask_ada");
  if (!asked) return { toolCalls: [{ name: "ask_ada", args: { request: "What does Ada accept, and when does Ada look at requests?" } }] };
  let answer = asked.content;
  try { const v = JSON.parse(asked.content); answer = v.text ?? v.result ?? answer; } catch { /* not JSON: use it as it is */ }
  return { content: `Ada's desk says: ${String(answer).slice(0, 300)}` };
}

test("an outside site on the reference runtime calls Ada's intake", async (t) => {
  if (!(await exists(SRC)) || !(await exists(DIST))) { t.skip(`no outside site at ${SRC} or no built desks at ${DIST}`); return; }

  // The caller: the example site as published, with its partner list pointed at Ada.
  await fs.mkdir(path.join(ROOT, "tmp"), { recursive: true });
  const work = await fs.mkdtemp(path.join(ROOT, "tmp", "outside-"));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  const site = path.join(work, "site");
  await fs.cp(SRC, site, { recursive: true });
  const manifestFile = path.join(site, "agent-manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  manifest.allowed_peers = [ADA];
  await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2));
  const networkFile = path.join(site, manifest.networks[0].hocon);
  const network = JSON.parse(await fs.readFile(networkFile, "utf8"));
  const front = network.tools.find((a) => a.name === manifest.networks[0].front_man);
  front.tools = front.tools.filter((x) => !String(x).startsWith("http")).concat(ASK);
  network.link_labels = { [ASK]: "Ada's Desk" };
  await fs.writeFile(networkFile, JSON.stringify(network, null, 2));

  // Its runtime is the reference runtime, file for file.
  const same = [];
  for (const file of ["runner.js", "kernel.js", "remote.js", "hocon.js"]) {
    if (await exists(path.join(REFERENCE_RUNTIME, file))) same.push([file, await sha(path.join(site, "runtime", file)) === await sha(path.join(REFERENCE_RUNTIME, file))]);
  }
  assert.ok(same.length >= 3 && same.every(([, ok]) => ok), `the outside site's runtime is not the reference runtime: ${JSON.stringify(same)}`);
  step(`the outside site runs the reference runtime unchanged (${same.map(([f]) => f).join(", ")})`);

  const log = path.join(work, "ada-requests.jsonl");
  const children = [];
  const serve = (dir, port, extra = []) => children.push(spawn(process.execPath, [path.join(ROOT, "tools/official/serve_site.mjs"), dir, "--host", "127.0.0.1", "--port", String(port), ...extra], { stdio: "ignore" }));
  serve(path.join(DIST, "ada"), PORTS.ada, ["--log", log]);
  serve(site, PORTS.outside);
  const model = await startFakeModel({ port: PORTS.model, respond });
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  t.after(async () => { await browser.close().catch(() => {}); await model.close().catch(() => {}); for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } });
  for (const url of [`${ADA}/agent-manifest.json`, `${OUTSIDE}/agent-manifest.json`]) await until(async () => fetch(url).then((r) => r.ok, () => false), { ms: 15000, what: url });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${String(e).slice(0, 300)}`));
  await page.addInitScript(({ key, router }) => {
    if (window.top !== window) return;
    try {
      sessionStorage.setItem("nsweb-byok-tab-key", key);
      sessionStorage.setItem("nsweb-byok-model", "example-model");
      sessionStorage.setItem("nsweb-byok-router", router);
    } catch { /* storage not available */ }
  }, { key: KEY, router: `http://127.0.0.1:${PORTS.model}/v1` });
  await page.goto(`${OUTSIDE}/`);
  await page.locator("#ns-input").waitFor({ timeout: 20000 });
  // Only for the pictures: the site in our white and grey. The check itself runs on the site as it is.
  if (SHOTS) await page.addStyleTag({ content: OUTSIDE_LOOK });

  await page.locator("#ns-input").fill("Ask Ada's desk what it accepts and when it looks at requests.");
  await page.locator("#ns-send").click();
  const card = page.locator(".ns-consent").last();
  await card.waitFor({ timeout: 40000 });
  const consent = (await card.innerText()).replace(/\s+/g, " ");
  step(`consent card: ${consent.slice(0, 150)}`);
  assert.match(consent, /Ada's Desk/);
  await shot(page, "10-outside-consent");
  await card.getByRole("button", { name: /allow/i }).first().click();

  const said = await until(async () => {
    const all = (await page.locator(".ns-msg.bot").allInnerTexts().catch(() => [])).join("\n");
    return /Ada's desk says:/.test(all) && /21:00/.test(all) ? all : "";
  }, { ms: 60000, what: "Ada's answer in the outside site's chat" });
  await shot(page, "11-outside-answer");
  step(`the outside site's chat shows Ada's review hours: ${(said.match(/Ada's desk says:[^\n]{0,160}/) ?? [""])[0]}`);

  // Ada's intake ran in the outside page: the model saw Ada's instructions, and Ada's server saw the outside origin.
  assert.ok(model.log.some((e) => JSON.stringify(e.body).includes("public intake of Ada's desk")), "Ada's intake network never ran");
  const seen = (await fs.readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const fromOutside = seen.filter((r) => r.origin === OUTSIDE).map((r) => r.path);
  step(`Ada's server was read from ${OUTSIDE} (cross-origin): ${[...new Set(fromOutside)].join(", ")}`);
  assert.ok(fromOutside.some((p) => p.includes("agent-manifest.json")), "Ada's manifest was not read from the outside origin");
  assert.ok(fromOutside.some((p) => p.includes("ask_ada")), "Ada's network file was not read from the outside origin");
  // Nobody opens Ada's own page here, so a request for her action bridge is the outside page's frame.
  assert.ok(seen.some((r) => r.path.includes("bridge/action-bridge.html") && r.status === 200), "Ada's action bridge was not loaded");
  assert.deepEqual(problems, []);
});
