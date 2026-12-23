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
/** A clone of the reference repository, next to this one or in AGENTIC_WEB_DIR. The outside site comes from it. */
export const REFERENCE = path.resolve(process.env.AGENTIC_WEB_DIR ?? path.join(ROOT, "..", "agentic-web"));
export const KEY = "sk-canary-handoff-desk-0001"; // never a real key: the check follows where it goes

export async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright"].filter(Boolean);
  for (const name of candidates) {
    try { return await import(name); } catch { /* try the next one */ }
  }
  throw new Error("Playwright is not available. Run `npm install`, or set PLAYWRIGHT_MODULE to its path.");
}

/** Chromium for a check. It starts before any server does, so a missing browser ends the run with one line that says what to do. */
export async function launchBrowser() {
  const { chromium } = await loadPlaywright();
  try { return await chromium.launch({ headless: true }); }
  catch (error) {
    if (/Executable doesn't exist/.test(String(error?.message))) throw new Error("Chromium is not installed for Playwright. Run `npx playwright install chromium` once.");
    throw error;
  }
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
  const browser = await launchBrowser();
  const children = [];
  let model = null, closed = false;
  const stopServers = () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } };
  const close = async () => {
    if (closed) return;
    closed = true;
    await browser.close().catch(() => {});
    await model?.close().catch(() => {});
    stopServers();
  };
  process.on("exit", stopServers);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  const serve = (key, port) => {
    const child = spawn(process.execPath, [path.join(ROOT, "tools/official/serve_site.mjs"), path.join(dist, key), "--host", "127.0.0.1", "--port", String(port)], { stdio: "ignore" });
    children.push(child);
  };
  try {
    serve("ada", ports.ada);
    serve("ben", ports.ben);
    model = await startFakeModel({ port: ports.model, respond });
    await waitUp(`http://127.0.0.1:${ports.ada}/agent-manifest.json`);
    await waitUp(`http://127.0.0.1:${ports.ben}/agent-manifest.json`);
    await assertServesThisBuild(dist, "ada", ports.ada);
    await assertServesThisBuild(dist, "ben", ports.ben);
  } catch (error) { await close(); throw error; }
  const urls = { ada: `http://127.0.0.1:${ports.ada}/`, ben: `http://localhost:${ports.ben}/`, model: `http://127.0.0.1:${ports.model}/v1` };
  const leaks = [];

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

/**
 * Faces in the desk's own palette are white or grey. A face that is pale and tinted (cream, apricot, pink,
 * mint, a wash of blue) reads as decoration, so the check finds any 12px or more across: light (HSL lightness 0.8 or more after
 * laying it on white) and tinted (its channels differ by 10 or more of 255). The blue buttons, the person's
 * blue bubble and the black choice buttons are deep colours and pass. Words in amber or yellow are found too.
 * With `probes`, one of each state the screens may not be showing now (a card being remade, a stopped choice,
 * a refused link, a link form, the key help, the developer log's rows, the model line's states) is put on the
 * page for the check and taken off again.
 */
export function paleFaces(page, { probes = false } = {}) {
  return page.evaluate((probes) => {
    const channels = (c) => {
      const srgb = c.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/);
      if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, srgb[4] === undefined ? 1 : Number(srgb[4])];
      const [r, g, b, a = 1] = (c.match(/[\d.]+/g) ?? []).map(Number);
      return [r, g, b, a];
    };
    const onWhite = (c) => { const [r, g, b, a] = channels(c); return a ? [r, g, b].map((v) => 255 - a * (255 - v)) : null; };
    const paleTint = (c) => { const v = onWhite(c); if (!v) return false; const hi = Math.max(...v), lo = Math.min(...v); return (hi + lo) / 2 >= 204 && hi - lo >= 10; };
    const amber = (c) => {
      const [r, g, b, a] = channels(c); if (!a) return false;
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo; if (d < 60) return false;
      const hue = hi === r ? 60 * (((g - b) / d + 6) % 6) : hi === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
      return hue >= 20 && hue <= 70;
    };
    const added = [];
    if (probes) {
      const put = (parent, html) => { if (!parent) return; const box = document.createElement("div"); box.dataset.paleProbe = ""; box.innerHTML = html; parent.append(box); added.push(box); };
      put(document.querySelector("#stage"), `<div class="pending">probe</div><p class="notice notice-bad">probe</p><p class="notice notice-ok">probe</p>
        <section class="decide-bar"><p class="stop">probe</p></section><ul class="coverage"><li class="partial"><b>probe</b></li><li class="done"><b>probe</b></li></ul>
        <ul class="ledger"><li><span class="who who-agent">desk assistant</span></li></ul>`);
      put(document.querySelector("#agent-app"), `<div class="ns-msgs"><div class="ns-msg bot ns-linker">probe</div><div class="ns-msg bot ns-consent">probe</div></div>
        <div class="ns-key-help">probe</div><span class="ns-llmbadge mock">probe</span><span class="ns-llmbadge real">probe</span><span class="ns-llmbadge pending">probe</span><span class="ns-llmbadge error">probe</span>
        <div class="ns-graph"><div class="ns-node origin">probe</div><div class="ns-tbox active">probe</div></div>
        <div class="ns-log"><div class="ns-row k-remote_call">probe</div><div class="ns-row k-mcp_call">probe</div><div class="ns-row k-error">probe</div><div class="ns-row status-error">probe</div><span class="ns-pill">probe</span></div>`);
    }
    const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${[...el.classList].map((c) => `.${c}`).join("")}`;
    const found = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!el.checkVisibility?.() || !el.getClientRects().length) continue;
      const own = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      // A face is something words sit on: a dot or a hairline smaller than 12px across is not one.
      if (Math.min(box.width, box.height) >= 12 && paleTint(own.backgroundColor)) found.push(`face ${name(el)} ${own.backgroundColor}`);
      for (const pseudo of ["::before", "::after"]) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content !== "none" && ps.display !== "none" && paleTint(ps.backgroundColor)) found.push(`face ${name(el)}${pseudo} ${ps.backgroundColor}`);
      }
      if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && amber(own.color)) found.push(`words ${name(el)} ${own.color}`);
    }
    for (const box of added) box.remove();
    return found;
  }, probes);
}
