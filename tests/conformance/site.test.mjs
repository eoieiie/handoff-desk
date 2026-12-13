// The built desks, not a fixture: both pass every static rule and the official check, their actions
// register with the runtime's own validator, and the actions and the bridge carry a request from one
// desk to the other the way the agents will, with no model in between (GATE-02, OAW-6-06).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildSite, DEFAULTS } from "../../tools/build_sites.mjs";
import { checkSite, loadSite } from "../../tools/oaw-static.mjs";
import { ActionRegistry } from "../../runtime/actions.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRATCH = path.join(HERE, "..", "..", "tmp", "site-test"); // its own folder: test files run at the same time
after(() => rm(SCRATCH, { recursive: true, force: true }));

await mkdir(SCRATCH, { recursive: true });
const OUT = await mkdtemp(path.join(SCRATCH, "dist-"));
const built = {};
for (const key of ["ada", "ben"]) built[key] = await buildSite(key, { out: OUT, commit: "test", builtAt: "2027-01-05T00:00:00Z" });
const load = (key, rel) => import(pathToFileURL(path.join(built[key].dir, rel)).href);

for (const key of ["ada", "ben"]) {
  test(`SUB-02 / OAW-2 the built ${key} desk passes every static rule`, async () => {
    const results = checkSite(await loadSite(built[key].dir));
    const failed = results.filter((r) => !r.ok);
    assert.deepEqual(failed.map((r) => `${r.id}: ${r.detail}`), []);
    assert.ok(results.length >= 16);
  });

  test(`OAW-3.1-01 the ${key} desk's actions pass the runtime's own registration checks and are listed in the manifest`, async () => {
    const manifest = JSON.parse(await readFile(path.join(built[key].dir, "agent-manifest.json"), "utf8"));
    const local = []; const shared = [];
    (await load(key, "site-actions.js")).registerActions({ register: (d) => local.push(d) });
    (await load(key, "bridge/bridge-actions.js")).registerActions({ register: (d) => shared.push(d) });
    const registry = new ActionRegistry();
    for (const d of local) registry.register({ base: `http://x/${key}`, network: `${key}_desk` }, d);
    for (const d of shared) registry.register({ base: `http://x/${key}`, network: `ask_${key}` }, d);
    assert.deepEqual([...local, ...shared].map((d) => d.name).sort(), [...manifest.actions.agentTools].sort());
    assert.ok(local.every((d) => d.availability === undefined) && shared.every((d) => d.availability === "bridge"));
    assert.ok(shared.every((d) => d.effect === "read"));
  });

  test(`GATE-02 the ${key} desk's agents have no action that accepts, approves, declines, sends or releases`, async () => {
    const source = await readFile(path.join(built[key].dir, "site-actions.js"), "utf8");
    const names = [...source.matchAll(/name: "([a-z_]+)"/g)].map((m) => m[1]);
    assert.ok(names.length >= 9);
    for (const name of names) assert.doesNotMatch(name, /accept|approve|decline|send|release|decide|choose|undo|settings/);
    assert.doesNotMatch(source, /PERSON|kind: "human"|approveOutgoing|releaseOutgoing|chooseOption|releaseReply|\.accept\(|\.decline\(/);
    const bridge = await readFile(path.join(built[key].dir, "bridge/bridge-actions.js"), "utf8");
    assert.doesNotMatch(bridge, /indexedDB|localStorage|IdbStore|desk-instance/);
  });
}

test("OAW-6 each desk lists the other's intake network, allows that origin, and gives the partner only the named private fields", async () => {
  for (const [key, other] of [["ada", "ben"], ["ben", "ada"]]) {
    const manifest = JSON.parse(await readFile(path.join(built[key].dir, "agent-manifest.json"), "utf8"));
    const desk = JSON.parse(await readFile(path.join(built[key].dir, `${key}_desk.network.json`), "utf8"));
    const front = desk.tools.find((t) => t.name === "desk");
    const url = `${DEFAULTS.origins[other]}/ask_${other}`;
    assert.ok(front.tools.includes(url));
    assert.deepEqual(manifest.allowed_peers, [DEFAULTS.origins[other]]);
    assert.equal(manifest.peer_policy.mode, "closed");
    assert.deepEqual(front.allow, { to_downstream: { sly_data: ["outgoing"] }, from_downstream: { sly_data: ["handoff"] } });
    assert.ok(desk.link_labels[url]);
    const ask = JSON.parse(await readFile(path.join(built[key].dir, `ask_${key}.network.json`), "utf8"));
    assert.deepEqual(ask.tools.find((t) => t.name === `ask_${key}`).allow, { to_upstream: { sly_data: ["handoff"] } });
    // The model is never told the request text or the link: the instructions say so and no tool takes them.
    assert.match(front.instructions, /never copy it/);
  }
});

test("HAND-01 / APPR-01 a request goes from Ben's agent to Ada's intake and back to Ben's approval queue, and only Ben's click makes a link", async () => {
  const benA = await load("ben", "site-actions.js");
  const benDesk = await load("ben", "js/desk-instance.js");
  const adaBridge = await load("ada", "bridge/bridge-actions.js");
  const adaDesk = await load("ada", "js/desk-instance.js");
  const defs = {};
  benA.registerActions({ register: (d) => (defs[d.name] = d) });
  const bridge = {};
  adaBridge.registerActions({ register: (d) => (bridge[d.name] = d) });
  await benDesk.ready; await adaDesk.ready;

  const incomplete = await defs.update_outgoing.execute({ to: "ada", title: "Pick a venue", text: "Please compare the two halls." });
  assert.equal(incomplete.ok, true);
  assert.ok(incomplete.still_missing.length > 0);
  const missing = await bridge.prepare_handoff.execute({}, { slyData: { outgoing: await benDesk.desk.composeArgs() } });
  assert.equal(missing.ok, false);
  assert.match(missing.ask, /Ask the sender/);

  assert.equal((await benDesk.desk.addAttachment({ name: "hall-quote.txt", text: "Harbor Hall quote. Deposit of 400 due on booking, refundable until 14 February. Capacity 40." }, benDesk.PERSON)).ok, true);
  const filled = await defs.update_outgoing.execute({
    done_when: "Ben can book one venue", situation: "Ben needs a venue for the March offsite.",
    options: [{ id: "a", title: "Harbor Hall", changes: "Books the hall today; the deposit of 400 is paid on Friday." }, { id: "b", title: "Loft Studio", changes: "Waits for the loft's quote; the date may move a week." }],
    recommendation_option: "a", recommendation_why: "Its date is free for the whole team.", due: "2099-01-08T17:00:00+09:00", if_late: "The hall goes to the next group.",
  });
  assert.deepEqual(filled.still_missing, []);

  const outgoing = await benDesk.desk.composeArgs();
  const prepared = await bridge.prepare_handoff.execute({ due_choice: undefined }, { slyData: { outgoing } });
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  assert.ok(!JSON.stringify({ ...prepared, sly_data: undefined }).includes("#h="), "the model-visible result holds no link");
  assert.ok(prepared.sly_data.handoff.hash.startsWith("#h=v1."));
  assert.equal(prepared.sly_data.handoff.payload.attachments[0].text, outgoing.attachments[0].text);

  const nothing = await defs.stage_request.execute({}, { slyData: {} });
  assert.equal(nothing.ok, false);
  const staged = await defs.stage_request.execute({}, { slyData: { handoff: prepared.sly_data.handoff } });
  assert.equal(staged.ok, true);
  const item = await benDesk.desk.getItem(staged.request_id);
  assert.equal(item.status, "staged");
  await assert.rejects(() => benDesk.desk.getOutgoingLink(item.id));
  await benDesk.desk.approveOutgoing(item.id, benDesk.PERSON);
  const sent = await benDesk.desk.releaseOutgoing(item.id, benDesk.PERSON);
  assert.match(sent.link, /^http:\/\/127\.0\.0\.1:4731\/#h=v1\./);
  const opened = await adaDesk.desk.openLink(sent.link);
  assert.equal(opened.ok, true);
  assert.equal(opened.item.request.title, "Pick a venue");
  assert.deepEqual(await benDesk.desk.verifyLedger(), { ok: true });
});

test("HAND-01c an attachment longer than one page is read to its end, page by page, with the same text that is checked", async () => {
  const { encodeHandoff } = await import("../../src/core/link.mjs");
  const adaA = await load("ada", "site-actions.js");
  const adaDesk = await load("ada", "js/desk-instance.js");
  const defs = {};
  adaA.registerActions({ register: (d) => (defs[d.name] = d) });
  await adaDesk.ready;
  const long = Array.from({ length: 650 }, (_, i) => `Line ${String(i).padStart(4, "0")} of the hall quote.`).join("\n"); // about 19,000 characters
  assert.ok(long.length > 12000 && long.length <= 20000);
  const payload = {
    v: 1, type: "request", id: "r_longread", created: "2027-01-05T09:00:00.000Z",
    from: { name: "Ben", desk_id: "desk_ben", desk: DEFAULTS.origins.ben }, to: { name: "Ada", desk_id: "desk_ada", desk: DEFAULTS.origins.ada },
    title: "Read a long quote", text: "Please read the quote.",
    fields: { deliverable: "A summary", done_when: "Ben can book", due: "2099-01-08T17:00:00+09:00", if_late: "The hall goes to the next group.", before_review: false },
    card: {
      situation: "Ben needs a venue.", options: [{ id: "a", title: "Harbor Hall", changes: "Books the hall." }, { id: "b", title: "Loft Studio", changes: "Waits." }],
      recommendation: { option: "a", why: "Its date is free." }, due: "2099-01-08T17:00:00+09:00", if_late: "The hall goes to the next group.",
    },
    attachments: [{ name: "long-quote.txt", mime: "text/plain", text: long }, { name: "short.txt", mime: "text/plain", text: "Capacity 40." }],
  };
  const opened = await adaDesk.desk.openLink(`${DEFAULTS.origins.ada}/${(await encodeHandoff(payload)).hash}`);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const first = await defs.read_request.execute({ id: "r_longread" });
  const [a1, shortOne] = first.attachments;
  assert.equal(a1.cut, true);
  assert.equal(a1.next_offset, 12000);
  assert.equal(a1.characters, long.length);
  assert.equal(shortOne.cut, false);
  assert.equal(shortOne.next_offset, null);
  let text = a1.text; let next = a1.next_offset; let pages = 1;
  while (next !== null) {
    const more = await defs.read_request.execute({ id: "r_longread", attachment: "long-quote.txt", offset: next });
    const page = more.attachments[0];
    assert.equal(page.from, next);
    text += page.text; next = page.next_offset; pages += 1;
    assert.ok(pages < 5);
  }
  assert.equal(text, long);
  assert.equal(pages, 2);
  // A quote that sits past the first page is found by the same check the person sees.
  const late = "Line 0649 of the hall quote.";
  const check = await defs.check_draft.execute({ id: "r_longread", text: "The quote ends as follows.", evidence: [{ kind: "quote", source: "attachment:long-quote.txt", text: late }] });
  assert.equal(check.ok, true, JSON.stringify(check));
});
