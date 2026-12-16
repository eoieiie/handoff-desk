// Starts what an end-to-end check needs: the two built desks on their own addresses (with the
// headers the skill asks a host to send), a scripted model provider, and a browser. Everything is
// stopped when `close()` runs, or when this process ends.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startFakeModel } from "./fake_model.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "../..");
export const KEY = "sk-canary-handoff-desk-0001"; // never a real key: the check follows where it goes

export async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright"].filter(Boolean);
  for (const name of candidates) {
    try { return await import(name); } catch { /* try the next one */ }
  }
  throw new Error("Playwright is not available. Run `npm i -D playwright && npx playwright install chromium`, or set PLAYWRIGHT_MODULE to its path.");
}

async function waitUp(url, ms = 15000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`${url} did not come up`);
}

/**
 * Ports: three in a row from E2E_PORT_BASE (default 4731). A desk built for other ports needs the same
 * base: node tools/build_sites.mjs --ada-origin http://127.0.0.1:<base> --ben-origin http://localhost:<base+1>.
 */
const BASE = Number(process.env.E2E_PORT_BASE ?? 4731);

/** A server left over from an earlier run can hold the port and answer with an older build. Say so, loudly. */
async function assertServesThisBuild(dist, key, port) {
  const builtAt = (text) => { try { return JSON.parse(text).built_at ?? null; } catch { return null; } };
  const want = builtAt(await readFile(path.join(dist, key, "build.json"), "utf8"));
  const got = builtAt(await fetch(`http://127.0.0.1:${port}/build.json`).then((r) => r.text()).catch(() => ""));
  if (!want || want !== got) {
    throw new Error(`Port ${port} serves a different build than ${path.join(dist, key)}. An old server still holds it: stop it, or set E2E_PORT_BASE to a free port and build with the matching origins.`);
  }
}

export async function startHarness({ dist, respond, ports = { ada: BASE, ben: BASE + 1, model: BASE + 2 } }) {
  const children = [];
  const serve = (key, port) => {
    const child = spawn(process.execPath, [path.join(ROOT, "tools/official/serve_site.mjs"), path.join(dist, key), "--host", "127.0.0.1", "--port", String(port)], { stdio: "ignore" });
    children.push(child);
  };
  serve("ada", ports.ada);
  serve("ben", ports.ben);
  const model = await startFakeModel({ port: ports.model, respond });
  await waitUp(`http://127.0.0.1:${ports.ada}/agent-manifest.json`);
  await waitUp(`http://127.0.0.1:${ports.ben}/agent-manifest.json`);
  try {
    await assertServesThisBuild(dist, "ada", ports.ada);
    await assertServesThisBuild(dist, "ben", ports.ben);
  } catch (error) { await model.close().catch(() => {}); for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } throw error; }
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });
  const urls = { ada: `http://127.0.0.1:${ports.ada}/`, ben: `http://localhost:${ports.ben}/`, model: `http://127.0.0.1:${ports.model}/v1` };
  const leaks = [];
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await browser.close().catch(() => {});
    await model.close().catch(() => {});
    for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ }
  };
  process.on("exit", () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } });

  /**
   * A fresh browser profile with one page. `withKey` saves a model setup for the tab the way a
   * person would: a key, a model name and a provider address, in the tab's own storage.
   */
  async function open(which, { withKey = true, viewport = { width: 1280, height: 900 }, context = null } = {}) {
    const ctx = context ?? await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const problems = [];
    // Anywhere the key appears outside the model provider's own requests is a leak (KEY-01).
    page.on("request", (r) => {
      if (r.url().startsWith(urls.model)) return;
      const seen = `${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ""}`;
      if (seen.includes(KEY)) leaks.push(r.url());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${String(e).slice(0, 300)}`));
    page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text().slice(0, 300)}`); });
    if (withKey) {
      await page.addInitScript(({ key, router, modelName }) => {
        if (window.top !== window) return;
        try {
          sessionStorage.setItem("nsweb-byok-tab-key", key);
          sessionStorage.setItem("nsweb-byok-model", modelName);
          sessionStorage.setItem("nsweb-byok-router", router);
        } catch { /* storage not available */ }
      }, { key: KEY, router: urls.model, modelName: process.env.E2E_MODEL_NAME ?? "example-model" });
    }
    await page.goto(urls[which]);
    await page.waitForSelector("html[data-ready='true']", { timeout: 20000 });
    return { page, ctx, problems };
  }

  return { urls, model, browser, open, close, leaks };
}

/** Wait until `check()` is truthy, polling. */
export async function until(check, { ms = 30000, every = 100, what = "the condition" } = {}) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Our pictures of the outside site (the check's screenshots and the video) show it in our white and grey:
 *  its warm paper, amber consent card, orange focus ring and orange Update button, and its sail mark, are
 *  covered by this style.
 *  Only the picture changes: the site's files are served as they are. Its navy buttons stay, so it still
 *  reads as another site. */
export const OUTSIDE_LOOK = [
  ":root { --paper: #ffffff; --paper-deep: #f0f1f4; --line: #eceef1; --line-strong: #e5e7eb; --warn-bg: #f0f1f4; --warn-line: #f0f1f4; --focus: var(--brand); --shadow: 0 10px 30px rgba(16, 18, 23, .08); }",
  "#agent-app .ns-inputbar:focus-within::before { border-color: var(--line-strong); }",
  "#agent-app .ns-inputbar:has(.ns-input:focus-visible)::before { outline: 0; }",
  "#agent-app .ns-inputbar[data-turn-active=\"true\"]::before { box-shadow: var(--shadow); }",
  "#agent-app .ns-title::before, #agent-app .ns-msg.bot:not(.ns-turn-status, .ns-consent, .ns-linker)::before { display: none; }",
].join("\n");
