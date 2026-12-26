// End to end: two desks on two addresses, the real runtime, the real networks and the real pages,
// with a scripted model. Run with `npm run e2e` after building the desks:
//   node tools/build_sites.mjs --out dist && DESK_DIST=dist node --test tests/e2e/two_desks.e2e.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { startHarness, until, KEY, ROOT, paleFaces } from "./harness.mjs";
import { scripted, mode, EXAMPLE_QUOTES } from "./script.mjs";

/** The label of the step a request is on, without its icon. */
const nowStep = async (page) => (await page.locator(".flow li.now").first().textContent()).replace(/^[✓●○]\s*/, "").trim();


const DIST = path.resolve(process.env.DESK_DIST ?? path.join(ROOT, "dist"));
const SHOTS = process.env.E2E_SHOTS ? path.resolve(process.env.E2E_SHOTS) : null;
const step = (msg) => console.log(`  - ${msg}`);

const chat = async (page, message) => {
  await page.locator("#ns-input").fill(message);
  await page.locator("#ns-send").click();
};
const allowPartner = async (page, always = false) => {
  const card = page.locator(".ns-consent").last();
  await card.waitFor({ timeout: 40000 });
  step(`consent card: ${(await card.innerText()).replace(/\s+/g, " ").slice(0, 160)}`);
  // The card wears the face of the assistant's replies, not a warm one, and every label on it reads at 4.5:1 or more.
  const look = await consentLook(page);
  assert.equal(look.face, look.reply, "the consent card is not on the assistant's reply face");
  assert.deepEqual(look.low, [], "a label on the consent card has too little contrast");
  await card.getByRole("button", { name: always ? /always allow/i : /allow/i }).first().click();
};
/** The consent card's face, the face of the assistant's replies, and any label on the card under 4.5:1. */
const consentLook = (page) => page.evaluate(() => {
  const rgb = (c) => (c.match(/[\d.]+/g) ?? []).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const opaque = (c) => rgb(c)[3] !== 0;
  const card = [...document.querySelectorAll("#ns-msgs .ns-consent")].pop();
  const probe = document.createElement("div");
  probe.style.background = "var(--ns-msgbg)";
  card.parentElement.append(probe);
  const reply = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const low = [];
  for (const el of card.querySelectorAll("*")) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    let bg = getComputedStyle(card).backgroundColor;
    for (let e = el; e && e !== card; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (opaque(c)) { bg = c; break; } }
    const r = ratio(getComputedStyle(el).color, bg);
    if (r < 4.5) low.push(`${el.textContent.trim().slice(0, 30)}: ${r.toFixed(2)}`);
  }
  return { face: getComputedStyle(card).backgroundColor, reply, low };
});
/** Every pictured screen is checked for pale tinted faces and amber words, whether or not pictures are taken. */
const shot = async (page, name) => {
  assert.deepEqual(await paleFaces(page), [], `${name}: a pale tinted face or amber words`);
  if (SHOTS) { await fs.mkdir(SHOTS, { recursive: true }); await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); }
};

test("two desks: a request goes out, is decided, and the answer comes back", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const { ada, ben } = await Promise.all([h.open("ada"), h.open("ben")]).then(([a, b]) => ({ ada: a, ben: b }));

  await t.test("the first screen shows the whole way a request goes", async () => {
    const steps = await ada.page.getByRole("list", { name: "How a request goes" }).innerText();
    for (const part of [/Ask/, /Handed back if a part is missing/, /assistant fills it in/, /You approve/, /answer comes back, quotes checked/]) assert.match(steps, part);
    await shot(ada.page, "00-first-screen");
  });

  await t.test("Ada writes a request on her page", async () => {
    await ada.page.locator("#top").getByRole("button", { name: "Write a request" }).click();
    await ada.page.getByRole("button", { name: "Fill in an example" }).click();
    await until(async () => (await ada.page.locator(".compose input[type='text']").first().inputValue()).length > 0, { what: "the form filled" });
    assert.match(await ada.page.locator(".panel").innerText(), /The card is complete/);
    await shot(ada.page, "01-compose");
    // The request goes without a line the receiving desk asks for: when it counts as answered.
    const dw = ada.page.getByLabel("You can call it answered when"); await dw.fill(""); await dw.blur();
    await until(async () => (await ada.page.evaluate(async () => (await window.__desk.desk.getCompose()).done_when)) === "", { what: "the field emptied" });
  });

  let outgoingId = "";
  await t.test("her assistant prepares it for Ben's desk and stages it, and nothing is sent", async () => {
    await chat(ada.page, "Prepare the request I wrote for Ben's desk and put it in my approval queue.");
    await allowPartner(ada.page, true);
    // Ben's intake hands it back once: the request does not say when it counts as answered. Nothing is staged, and the assistant says why.
    await until(async () => /handed the request back/.test(await ada.page.locator("#ns-msgs").innerText()), { ms: 40000, what: "the hand-back line" });
    assert.equal(await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).filter((i) => i.dir === "out").length), 0, "a request was staged although its gap was not filled");
    await shot(ada.page, "02a-handed-back");
    await chat(ada.page, "Prepare the request again. It counts as answered when we can book one venue.");
    outgoingId = await until(async () => ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "out" && i.status === "staged")?.id), { ms: 60000, what: "a staged request" });
    step(`staged ${outgoingId}`);
    await ada.page.getByRole("heading", { name: "Read it, then approve" }).waitFor();
    assert.match(await ada.page.locator("#stage").innerText(), /Needs your approval/);
    // While it waits, the assistant's line says so, and the model is named once, the same way before and after its first answer.
    await until(async () => /waits for your approval/.test(await ada.page.locator("#ns-msgs").innerText()), { what: "the assistant's line about the queue" });
    assert.equal((await ada.page.locator("#agent-app .ns-llmbadge").innerText()).trim(), "Model: example-model");
    const gate = await ada.page.evaluate(async (id) => { try { await window.__desk.desk.getOutgoingLink(id); return "leaked"; } catch (e) { return String(e.message); } }, outgoingId);
    assert.match(gate, /before a person approves/i);
    // The other desk handed it back once for the missing line, the assistant filled it from what Ada said, and only then was it staged.
    const talk = await ada.page.locator("#ns-msgs").innerText();
    assert.match(talk, /handed the request back/);
    assert.match(talk, /took it this time/);
    const filled = await ada.page.evaluate(async (id) => (await window.__desk.desk.getItem(id)).request.fields.done_when, outgoingId);
    assert.equal(filled, "we can book one venue", "the line the assistant added is Ada's own words");
    await shot(ada.page, "02-staged");
  });

  let link = "";
  await t.test("Ada approves and copies the link", async () => {
    await ada.page.getByRole("button", { name: "Approve" }).click();
    link = await until(async () => { const v = await ada.page.locator("input[aria-label='Request link']").inputValue().catch(() => ""); return v.startsWith("http") ? v : ""; }, { what: "the link" });
    assert.ok(link.startsWith(`${h.urls.ben}#h=v1.`), `the link opens Ben's desk: ${link.slice(0, 60)}`);
    // The chat line follows the request: approved, but not passed on yet.
    await until(async () => /Approved\. The link has not been copied for Ben yet\./.test(await ada.page.locator("#ns-msgs").innerText()), { what: "the chat line after approval" });
    assert.ok(!/waits for your approval/.test(await ada.page.locator("#ns-msgs").innerText()), "the chat still says the request waits for approval");
    assert.match(await ada.page.locator("#stage").innerText(), /Approved, link not copied yet/);
    // One line says where it stands: prepared and approved are done, the link is the next step.
    assert.equal(await nowStep(ada.page), "Link copied");
    assert.equal(await ada.page.locator(".flow li.done").count(), 2);
    await ada.page.getByRole("button", { name: "Copy link" }).click();
    await until(async () => /Link copied for Ben\. Waiting for the answer; arrival is not confirmed\./.test(await ada.page.locator("#ns-msgs").innerText()), { what: "the chat line after the link was passed on" });
    // A copied link is not called delivered: the card, the label and the tab say what is known.
    await until(async () => /Link copied, delivery unconfirmed/.test(await ada.page.locator("#stage").innerText()), { what: "the label after the link was copied" });
    const copied = await ada.page.locator("#stage").innerText();
    assert.match(copied, /Link copied\. Waiting for Ben's answer/);
    assert.match(copied, /cannot see whether Ben got it/);
    assert.ok(!/\bSent\b/.test(copied), "a copied link is called sent");
    assert.equal(await nowStep(ada.page), "Arrived");
    assert.equal(await ada.page.locator(".flow li.done").count(), 3);
    assert.equal(await ada.page.getByRole("tab", { name: /^Outgoing/ }).count(), 1);
    assert.equal(await ada.page.getByRole("tab", { name: /^Sent/ }).count(), 0);
  });

  await t.test("Ben opens the link and sees the card", async () => {
    await ben.page.goto(link);
    await ben.page.waitForSelector("html[data-ready='true']");
    await ben.page.getByText("Harbor Hall").first().waitFor();
    await shot(ben.page, "03-ben-card");
    await ben.page.getByText("Add a note").click();
    await ben.page.getByRole("textbox", { name: /A note for the reply/ }).fill("Book it for the 21st.");
    await ben.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  });

  await t.test("the request's words reached Ben unchanged, and no model ever saw them", async () => {
    const sent = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "out").request);
    const got = await ben.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").request);
    assert.equal(got.text, sent.text);
    assert.deepEqual(got.attachments, sent.attachments);
    assert.deepEqual(got.card, sent.card);
    const seenByModel = JSON.stringify(h.model.log.map((e) => e.body.messages));
    assert.ok(!seenByModel.includes("Free dates: 14, 21"), "an attachment's text reached the model");
    assert.ok(!seenByModel.includes("The hall's quote is attached"), "the request's text reached the model");
  });

  await t.test("Ben passes the reply back and Ada sees it answered", async () => {
    const reply = await until(async () => { const v = await ben.page.locator("input[aria-label='Reply link']").inputValue().catch(() => ""); return v.startsWith("http") ? v : ""; }, { what: "the reply link" });
    await ben.page.getByRole("button", { name: "Copy link" }).click();
    await ada.page.goto(reply);
    await ada.page.waitForSelector("html[data-ready='true']");
    await ada.page.getByText(/chose Harbor Hall/).first().waitFor();
    assert.equal(await ada.page.locator(".flow li.done").count(), 4, "every step is done once the answer is here");
    // The chat no longer talks about a queue the request has left. It says the answer arrived, like the card does.
    await until(async () => /Ben's answer has arrived\./.test(await ada.page.locator("#ns-msgs").innerText()), { what: "the chat line after the answer" });
    const talk = await ada.page.locator("#ns-msgs").innerText();
    assert.ok(!/waits for your approval|Waiting for the answer|has not been copied/.test(talk), "the chat still describes an earlier state");
    assert.equal((await ada.page.locator("#agent-app .ns-llmbadge").innerText()).trim(), "Model: example-model");
    await ada.page.locator("#toast").waitFor({ state: "hidden", timeout: 8000 }).catch(() => {});
    await shot(ada.page, "04-answered");
  });

  await t.test("the model key reached the model provider and nowhere else", async () => {
    assert.ok(h.model.log.length > 0, "the assistant made model calls");
    assert.ok(h.model.log.every((e) => e.auth === `Bearer ${KEY}`));
    assert.deepEqual(h.leaks, [], "the key must not appear in any request outside the provider's");
    assert.deepEqual(ada.problems.filter((p) => /pageerror/.test(p)), []);
    assert.deepEqual(ben.problems.filter((p) => /pageerror/.test(p)), []);
  });

  if (process.env.E2E_DUMP) await fs.writeFile(process.env.E2E_DUMP, JSON.stringify(h.model.log.slice(0, 12).map((e) => ({ n: e.n, tools: e.body.tools?.map((x) => x.function?.name), messages: e.body.messages?.map((m) => ({ role: m.role, name: m.name, content: typeof m.content === "string" ? m.content.slice(0, 600) : m.content, tool_calls: m.tool_calls })) })), null, 1));
});

async function receive(h) {
  const ada = await h.open("ada");
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  await ada.page.getByRole("button", { name: "Get help preparing" }).click();
  return ada;
}

test("a received request: the assistant drafts with real quotes, and the person decides", async (t) => {
  mode.worker = "honest";
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await receive(h);
  await ada.page.getByText(/Draft reply to Ben/).waitFor({ timeout: 40000 });
  await ada.page.getByText(/Checked by the second assistant/).waitFor();
  const stage = await ada.page.locator("#stage").innerText();
  assert.match(stage, /2 of 2 quotes are in the request/);
  assert.match(stage, /1 of 2 asks covered/);
  // The reply that will go back is read before the choice: the draft and its quotes come first, then the buttons.
  const before = await ada.page.evaluate(() => ({ first: document.querySelector(".draft-fold").compareDocumentPosition(document.querySelector(".decide-bar")) & Node.DOCUMENT_POSITION_FOLLOWING, draft: document.querySelector(".draft-fold").innerText }));
  assert.ok(before.first, "the draft comes before the choice buttons");
  assert.match(before.draft, /Draft reply to Ben/);
  assert.match(before.draft, /Deposit of 400 EUR due on booking, refundable until 14 February\./);
  assert.match(before.draft, /hall-quote\.txt/);
  assert.match(await ada.page.locator(".decide-bar .bar-caption").innerText(), /Nothing leaves until you copy its link\./);
  await shot(ada.page, "05-draft");
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  const reply = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").reply_out.payload);
  assert.equal(reply.choice, "a");
  assert.deepEqual(reply.evidence.map((e) => e.text), EXAMPLE_QUOTES.map((e) => e.text));
  assert.deepEqual(h.leaks, []);
});

test("a received request: a quote that is not in the request blocks the choice until the draft is removed", async (t) => {
  mode.worker = "fabricate";
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => { mode.worker = "honest"; return h.close(); });
  const ada = await receive(h);
  await ada.page.getByText(/Draft reply to Ben/).waitFor({ timeout: 40000 });
  assert.match(await ada.page.locator("#stage").innerText(), /not in the request|not found|not part of/i);
  // The stop comes first: why choosing is paused, what is wrong, and the way out, with the buttons held back.
  await ada.page.getByText("Choosing is paused.").waitFor();
  assert.match(await ada.page.locator(".decide-bar .stop").innerText(), /quote in the draft is not in the request/i);
  // The problem quote and the line of the material that says the most like it are side by side, above the options.
  const pair = ada.page.locator(".decide-bar .mismatch").first();
  assert.match(await pair.locator(".side.bad").innerText(), /Deposit of 900 EUR due on booking, refundable until 2 February\./);
  assert.match(await pair.locator(".side").nth(1).innerText(), /hall-quote\.txt says[\s\S]*Deposit of 400 EUR due on booking, refundable until 14 February\./);
  const boxes = await ada.page.evaluate(() => ({ stop: document.querySelector(".decide-bar").getBoundingClientRect().top, options: document.querySelector(".options").getBoundingClientRect().top, position: getComputedStyle(document.querySelector(".decide-bar")).position }));
  assert.ok(boxes.stop < boxes.options, "the stop comes before the options");
  assert.equal(boxes.position, "static", "a paused bar stays in the page and covers nothing");
  // The assistant says what the checks found. It does not say everything is fine.
  const said = await ada.page.locator("#ns-msgs .ns-msg.bot").allInnerTexts();
  assert.ok(said.some((m) => /the checks found a problem: the quote is not in the request/.test(m)), said.join(" | "));
  assert.ok(!said.some((m) => /all checks passed|saved and checked/i.test(m)), "the assistant called a stopped draft fine");
  await ada.page.getByText("Draft needs a fix").first().waitFor();
  assert.equal(await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).isDisabled(), true);
  // The desk refuses the choice by itself, whatever the page shows.
  const refused = await ada.page.evaluate(async () => { const id = (await window.__desk.desk.listItems()).find((i) => i.dir === "in").id; return window.__desk.desk.chooseOption(id, "a", window.__desk.ctx.PERSON, {}); });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "locked");
  assert.equal(await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").status), "accepted");
  await shot(ada.page, "06-blocked");
  assert.equal(await ada.page.getByRole("button", { name: "Remove the draft and decide without it" }).isVisible(), false, "the other ways are folded");
  await ada.page.getByText("Other ways forward").click();
  await ada.page.getByRole("button", { name: "Remove the draft and decide without it" }).click();
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  assert.equal(await nowStep(ada.page), "Link copied");
});

test("a received request: a stopped quote is mended in place with the request's own line, and then the choice opens", async (t) => {
  mode.worker = "fabricate";
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => { mode.worker = "honest"; return h.close(); });
  const ada = await receive(h);
  await ada.page.getByText(/Draft reply to Ben/).waitFor({ timeout: 40000 });
  await ada.page.getByText("Choosing is paused.").waitFor();
  assert.equal(await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).isDisabled(), true);
  // One way forward is in front, the one that keeps the quote true. The others are folded under "Other ways forward".
  assert.equal(await ada.page.getByRole("button", { name: "Use hall-quote.txt's line" }).isVisible(), true);
  assert.equal(await ada.page.locator("details.other").evaluate((d) => d.open), false, "the other ways start folded");
  assert.deepEqual(await ada.page.locator("details.other button").allTextContents(), ["Drop this quote", "Edit the draft text", "Remove the draft and decide without it"]);
  await ada.page.getByRole("button", { name: "Use hall-quote.txt's line" }).click();
  await ada.page.getByText("Choosing is paused.").waitFor({ state: "detached" });
  assert.equal(await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).isDisabled(), false);
  const now = await ada.page.evaluate(async () => { const i = (await window.__desk.desk.listItems()).find((x) => x.dir === "in"); return { status: i.status, quotes: i.draft.evidence.map((e) => e.text), by: i.draft.by, version: i.draft.version }; });
  assert.deepEqual(now.quotes, ["Deposit of 400 EUR due on booking, refundable until 14 February."]);
  assert.equal(now.by, "human");
  assert.equal(now.status, "accepted");
  assert.deepEqual(await ada.page.evaluate(() => window.__desk.desk.verifyLedger()), { ok: true });
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  const reply = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").reply_out.payload);
  assert.equal(reply.choice, "a");
  assert.deepEqual(reply.evidence.map((e) => e.text), ["Deposit of 400 EUR due on booking, refundable until 14 February."]);
});

test("a received request: a made-up passage in the draft's text, beside true listed quotes, stops the choice and is mended in place (EVID-02h)", async (t) => {
  mode.worker = "fabricate_text";
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => { mode.worker = "honest"; return h.close(); });
  const ada = await receive(h);
  await ada.page.getByText(/Draft reply to Ben/).waitFor({ timeout: 40000 });
  await ada.page.getByText("Choosing is paused.").waitFor();
  assert.match(await ada.page.locator("#stage").innerText(), /2 of 2 quotes are in the request/, "the listed quotes are true");
  assert.match(await ada.page.locator(".decide-bar .stop").innerText(), /passage in quotation marks in the text is not in the request/i);
  assert.equal(await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).isDisabled(), true);
  const pair = ada.page.locator(".decide-bar .mismatch").first();
  assert.match(await pair.locator(".side.bad").innerText(), /Deposit of 900 EUR due on booking, refundable until 2 February\./);
  assert.match(await pair.locator(".side").nth(1).innerText(), /hall-quote\.txt says[\s\S]*Deposit of 400 EUR due on booking, refundable until 14 February\./);
  await shot(ada.page, "06b-blocked-text");
  // The assistant says what the checks found, in the words of the check, and the desk refuses by itself.
  const said = await ada.page.locator("#ns-msgs .ns-msg.bot").allInnerTexts();
  assert.ok(said.some((m) => /the checks found a problem: a quote in the text is not in the request/.test(m)), said.join(" | "));
  const refused = await ada.page.evaluate(async () => { const id = (await window.__desk.desk.listItems()).find((i) => i.dir === "in").id; return window.__desk.desk.chooseOption(id, "a", window.__desk.ctx.PERSON, {}); });
  assert.equal(refused.reason, "locked");
  // One tap puts the request's own line inside the person's quotation marks, and the choice opens.
  await ada.page.getByRole("button", { name: "Use hall-quote.txt's line" }).click();
  await ada.page.getByText("Choosing is paused.").waitFor({ state: "detached" });
  const now = await ada.page.evaluate(async () => { const i = (await window.__desk.desk.listItems()).find((x) => x.dir === "in"); return { text: i.draft.text, by: i.draft.by, status: i.status }; });
  assert.equal(now.text, 'The hall wrote: "Deposit of 400 EUR due on booking, refundable until 14 February." so choice A fits.');
  assert.equal(now.by, "human");
  assert.equal(now.status, "accepted");
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  const reply = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").reply_out.payload);
  assert.ok(reply.result.includes("14 February") && !reply.result.includes("900 EUR"), reply.result);
});

test("a received request: a personal word that is only inside a quote asks for a written reason before the reply is made (PRIV-03i)", async (t) => {
  mode.worker = "private_quote";
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => { mode.worker = "honest"; return h.close(); });
  const ada = await h.open("ada");
  await ada.page.evaluate(async () => window.__desk.desk.setSettings({ private_words: ["Hanna Berg"], references: [{ name: "home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March." }] }, window.__desk.ctx.PERSON));
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  await ada.page.getByRole("button", { name: "Get help preparing" }).click();
  await ada.page.getByText(/Draft reply to Ben/).waitFor({ timeout: 40000 });
  await ada.page.getByText(/Checked by the second assistant/).waitFor();
  assert.match(await ada.page.locator("#stage").innerText(), /2 of 2 quotes are in the request/, "both quotes are true");
  assert.match(await ada.page.locator("#stage").innerText(), /2 personal details in the draft, some in a quote/);
  assert.match(await ada.page.locator(".draft-fold").innerText(), /It holds a personal detail/);
  // The first choice is held until the person says why; nothing was made from the draft.
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  const why = ada.page.getByLabel("Why send it anyway");
  await why.waitFor({ state: "visible" });
  assert.equal(await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in").status), "accepted");
  await why.fill("Hanna agreed to be named");
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  const kept = await ada.page.evaluate(async () => ({ reply: (await window.__desk.desk.listItems()).find((i) => i.dir === "in").reply_out.payload, log: await window.__desk.desk.ledger() }));
  assert.equal(kept.reply.evidence.length, 2);
  assert.ok(kept.log.some((e) => e.type === "override" && e.data.why === "Hanna agreed to be named"));
});

test("the page fits a phone, a tablet and a laptop without sideways scrolling", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  for (const [width, height] of [[360, 800], [360, 667], [820, 800], [1280, 800], [1280, 720]]) {
    const ada = await h.open("ada", { viewport: { width, height } });
    await ada.page.getByRole("button", { name: "Try an example request" }).click();
    await ada.page.getByRole("heading", { name: /Example: pick a venue/ }).waitFor();
    const wide = await ada.page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
    assert.ok(wide.page <= wide.window, `${width}px: the page is ${wide.page}px wide`);
    await ada.page.evaluate(() => window.scrollTo(0, 0));
    // The choice buttons are in the first screen, even on a small phone.
    for (const name of [/^Choose A · Harbor Hall/, /^Choose B · Loft Studio/]) {
      const box = await ada.page.getByRole("button", { name }).boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= height, `${width}x${height}: ${name} is not in the first screen (${JSON.stringify(box)})`);
    }
    if (width === 360) {
      // The bar is only as tall as its buttons, and it covers neither the recommendation's reason nor, on the taller phone, the second choice.
      const at = await ada.page.evaluate(() => {
        const top = (sel, i = 0) => document.querySelectorAll(sel)[i].getBoundingClientRect();
        return { bar: top(".decide-bar"), why: top(".option.rec .option-why"), second: top(".option", 1), title: top(".option .option-title", 1) };
      });
      assert.ok(at.bar.height <= 84, `${width}x${height}: the bar is ${Math.round(at.bar.height)}px tall`);
      assert.match(await ada.page.locator(".decide-bar .bar-caption").innerText(), /Prepares your reply\. Nothing is sent yet\./, `${width}x${height}: the bar does not say what a click does`);
      assert.ok(at.why.bottom <= at.bar.top, `${width}x${height}: the bar covers the recommendation's reason`);
      assert.ok(at.second.bottom <= at.bar.top, `${width}x${height}: the bar covers the second choice (it ends ${Math.round(at.second.bottom)}px, the bar starts ${Math.round(at.bar.top)}px)`);
    }
    if (width === 360 && height === 800) {
      // On a phone the evidence and "I can't decide yet" sit far down the card: one row goes to each, and opens it.
      // A scroll lands on a whole pixel, so a box laid out on a fraction of one can start a fraction above the top.
      const inView = async (sel) => ada.page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.top >= -1 && r.top < window.innerHeight; }, sel);
      await ada.page.getByRole("navigation", { name: "Go to" }).getByRole("button", { name: "Decide later" }).click();
      assert.equal(await ada.page.evaluate(() => document.querySelector("#cant-decide").open), true, "Decide later did not open the reasons");
      assert.equal(await inView("#cant-decide"), true, "Decide later did not bring the reasons into view");
      await ada.page.evaluate(() => window.scrollTo(0, 0));
      await ada.page.getByRole("navigation", { name: "Go to" }).getByRole("button", { name: "Evidence" }).click();
      assert.equal(await ada.page.evaluate(() => document.querySelector("#evidence").open), true, "Evidence did not open the material");
      assert.equal(await inView("#evidence"), true, "Evidence did not come into view");
      await ada.page.evaluate(() => { document.querySelector("#evidence").open = false; document.querySelector("#cant-decide").open = false; window.scrollTo(0, 0); });
    }
    if (width >= 1024) {
      // On a short laptop window the assistant's input row still sits above the two lines under it.
      await ada.page.locator("#agent-app .ns-inputbar").waitFor();
      const at = await ada.page.evaluate(() => {
        const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
        return { input: r("#agent-app .ns-inputbar"), below: r(".agents-trace > summary") };
      });
      assert.ok(at.input && at.below && at.input.bottom <= at.below.top + 1, `${width}x${height}: the input row ends ${Math.round(at.input?.bottom)}px, the line below it starts ${Math.round(at.below?.top)}px`);
    }
    if (height === 800) await shot(ada.page, `07-width-${width}`);
    else if (width === 360) await shot(ada.page, `07-width-${width}x${height}`);
    await ada.ctx.close();
  }
});

test("'I can't decide yet' sends the card back, the other assistant remakes it, and the re-ask is counted", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await h.open("ada");
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  await ada.page.getByText("I can't decide yet").click();
  await ada.page.getByRole("button", { name: "The choices look the same" }).click();
  await ada.page.getByText("How it differs: Books now and pays the deposit.").waitFor({ timeout: 40000 });
  const item = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in"));
  assert.equal(item.view.pending_tag, null);
  assert.equal(item.view.extras.differences.a, "Books now and pays the deposit.");
  await shot(ada.page, "08-remade");
  await ada.page.getByRole("button", { name: /^Choose B · Loft Studio/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  const m = await ada.page.evaluate(() => window.__desk.desk.metrics());
  assert.equal(m.reasks, 1);
  assert.equal(m.one_go, 0);
});

test("a checker that reaches for the check tool first is told which tool the card needs, and the card is remade", async (t) => {
  mode.verifier = "wrong_first";
  t.after(() => { mode.verifier = "right"; });
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await h.open("ada");
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  await ada.page.getByText("I can't decide yet").click();
  await ada.page.getByRole("button", { name: "The choices look the same" }).click();
  await ada.page.getByText("How it differs: Books now and pays the deposit.").waitFor({ timeout: 40000 });
  const toolAnswers = h.model.log.flatMap((x) => x.body.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
  assert.ok(toolAnswers.some((c) => /no_draft/.test(c) && /website_update_view/.test(c)), "the check tool refused and named the card tool");
  const item = await ada.page.evaluate(async () => (await window.__desk.desk.listItems()).find((i) => i.dir === "in"));
  assert.equal(item.view.pending_tag, null);
});

test("a cut-off link says how much arrived, a wrong one is refused, the whole one opens", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await h.open("ada", { withKey: false });
  await ada.page.locator("#top").getByRole("button", { name: "Write a request" }).click();
  await ada.page.getByRole("button", { name: "Fill in an example" }).click();
  await until(async () => (await ada.page.locator(".compose input[type='text']").first().inputValue()).length > 0, { what: "the form filled" });
  await ada.page.getByRole("button", { name: "Prepare without the assistant" }).click();
  await ada.page.getByRole("heading", { name: "Read it, then approve" }).waitFor();
  await ada.page.getByRole("button", { name: "Approve" }).click();
  const link = await until(async () => { const v = await ada.page.locator("input[aria-label='Request link']").inputValue().catch(() => ""); return v.startsWith("http") ? v : ""; }, { what: "the link" });
  const ben = await h.open("ben", { withKey: false });
  await ben.page.locator("#top").getByRole("button", { name: "Open a link" }).click();
  const box = ben.page.getByRole("textbox", { name: /link or a saved file/i });
  await box.fill(link.slice(0, Math.floor(link.length * 0.6)));
  await ben.page.getByRole("button", { name: "Open", exact: true }).click();
  await ben.page.getByText(/characters arrived/).waitFor();
  await shot(ben.page, "09-cut-link");
  await box.fill("hello there");
  await ben.page.getByRole("button", { name: "Open", exact: true }).click();
  await ben.page.getByText("This is not a handoff link.").waitFor();
  await box.fill(link);
  await ben.page.getByRole("button", { name: "Open", exact: true }).click();
  await ben.page.getByRole("heading", { name: /Example: pick a venue/ }).waitFor();
  assert.equal((await ben.page.evaluate(async () => (await window.__desk.desk.listItems()).length)), 1);
});

test("with no key at all, a request can still be received, read, decided and answered", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await h.open("ada", { withKey: false });
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  assert.match(await ada.page.locator("#assistant-status").innerText(), /needs your AI provider key/i);
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).click();
  await ada.page.getByRole("heading", { name: /Reply ready/ }).waitFor();
  assert.equal(h.model.log.length, 0, "no model call was made");
});

test("no screen of the desk wears a pale tinted face or amber words: faces are white or grey, states are words", async (t) => {
  const h = await startHarness({ dist: DIST, respond: scripted });
  t.after(() => h.close());
  const ada = await h.open("ada", { withKey: false });
  const look = async (where, probes = false) => assert.deepEqual(await paleFaces(ada.page, { probes }), [], `${where}: a pale tinted face or amber words`);
  await ada.page.getByRole("button", { name: "Try an example request" }).click();
  await ada.page.getByRole("button", { name: /^Choose A · Harbor Hall/ }).waitFor();
  await look("the card, with every state the screens may show put beside it", true);
  // On the grey face of a card being remade, its field and its button are not the face's own grey.
  const onFace = await ada.page.evaluate(() => {
    const box = document.createElement("div");
    box.className = "pending";
    box.innerHTML = "<input type='text'><textarea></textarea><button>Add it myself</button>";
    document.querySelector("#stage").append(box);
    const bg = (el) => getComputedStyle(el).backgroundColor;
    const out = { face: bg(box), parts: [...box.children].map(bg) };
    box.remove();
    return out;
  });
  for (const part of onFace.parts) assert.notEqual(part, onFace.face, "a field or button on the remade card's face has the face's own colour");
  await ada.page.locator(".agents-trace > summary").click();
  await ada.page.locator("#agent-app .ns-settings > summary").click().catch(() => {});
  await look("the assistant's panels open");
  await ada.page.locator("#top").getByRole("button", { name: "Activity" }).click();
  await ada.page.getByText(/The log is intact/).waitFor();
  await look("the activity log");
  await ada.page.locator("#top").getByRole("button", { name: "Settings" }).click();
  await look("the settings");
});
