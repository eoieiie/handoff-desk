// Static conformance tests. Each test is named by the rule it proves and shows both
// sides: the good fixture passes, and each way of breaking the rule fails.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RULES, checkRule, loadSite } from "../../tools/oaw-static.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOOD = path.join(HERE, "..", "fixtures", "good-site");
const SCRATCH = path.join(HERE, "..", "..", "tmp", "static-test"); // its own folder: test files run at the same time

after(async () => {
  await rm(SCRATCH, { recursive: true, force: true });
});

async function brokenCopy(mutate) {
  await mkdir(SCRATCH, { recursive: true });
  const dir = await mkdtemp(path.join(SCRATCH, "site-"));
  await cp(GOOD, dir, { recursive: true });
  await mutate(dir);
  return dir;
}

async function editJson(dir, rel, edit) {
  const file = path.join(dir, rel);
  const value = JSON.parse(await readFile(file, "utf8"));
  edit(value);
  await writeFile(file, JSON.stringify(value, null, 2));
}

const desk = (n) => n.tools[0];
const worker = (n) => n.tools[1];

// rule id -> list of [what breaks it, mutation]
const BREAKS = {
  "OAW-2-01": [
    ["a missing agent", (d) => editJson(d, "demo_desk.network.json", (n) => n.tools.splice(1, 1))],
    ["an empty tools list", (d) => editJson(d, "ask_demo.network.json", (n) => { n.tools = []; })],
  ],
  "OAW-2-02": [
    ["JSON edited after the HOCON", (d) => editJson(d, "demo_desk.network.json", (n) => { worker(n).instructions += " Changed."; })],
  ],
  "OAW-2-03": [
    ["a substitution", (d) => editJson(d, "demo_desk.network.json", (n) => { worker(n).instructions = "Read ${HOME} first."; })],
    ["a local path", (d) => editJson(d, "ask_demo.network.json", (n) => { desk(n).tools = ["/Users/someone/tools/search"]; })],
    ["a file URL", (d) => editJson(d, "demo_desk.network.json", (n) => { worker(n).tools = ["file:///tmp/tool.js"]; })],
  ],
  "OAW-2.1-01": [
    ["no network description", (d) => editJson(d, "demo_desk.network.json", (n) => { delete n.metadata.description; })],
    ["a front_man that is not the front agent", (d) => editJson(d, "agent-manifest.json", (m) => { m.networks[0].front_man = "worker"; })],
  ],
  "OAW-2.1-02": [
    ["a duplicate agent name", (d) => editJson(d, "demo_desk.network.json", (n) => { n.tools[2].name = "worker"; })],
    ["no function description", (d) => editJson(d, "demo_desk.network.json", (n) => { delete worker(n).function.description; })],
    ["no instructions", (d) => editJson(d, "demo_desk.network.json", (n) => { delete worker(n).instructions; })],
  ],
  "OAW-2.1-03": [
    ["no input schema", (d) => editJson(d, "demo_desk.network.json", (n) => { delete worker(n).function.parameters; })],
  ],
  "OAW-2.1-04": [
    ["a field that goes back to the caller with no schema", (d) => editJson(d, "demo_desk.network.json", (n) => { desk(n).allow.to_upstream = { sly_data: ["answer"] }; })],
    ["a schema that names another field", (d) => editJson(d, "demo_desk.network.json", (n) => { desk(n).allow.to_upstream = { sly_data: ["answer"] }; desk(n).function.sly_data_output_schema = { type: "object", properties: { other: { type: "string" } } }; })],
    ["a field whose schema has no type", (d) => editJson(d, "demo_desk.network.json", (n) => { desk(n).allow.to_upstream = { sly_data: ["answer"] }; desk(n).function.sly_data_output_schema = { type: "object", properties: { answer: {} } }; })],
  ],
  "OAW-2.1-06": [
    ["a wildcard sly_data rule", (d) => editJson(d, "demo_desk.network.json", (n) => { desk(n).allow.to_downstream.sly_data = ["*"]; })],
    ["a blanket true", (d) => editJson(d, "demo_desk.network.json", (n) => { desk(n).allow.to_upstream = { sly_data: true }; })],
  ],
  "OAW-2.2-01": [
    ["a coded tool", (d) => editJson(d, "demo_desk.network.json", (n) => { worker(n).class = "tools.Search"; })],
    ["a coded-tool bundle", (d) => editJson(d, "agent-manifest.json", (m) => { m.coded_tools = { bundle: "./tools.js" }; })],
  ],
  "OAW-2.2-02": [
    ["an API key", (d) => editJson(d, "agent-manifest.json", (m) => { m.brand = "Desk sk-or-v1-0123456789abcdef0123"; })],
    ["an email address", (d) => editJson(d, "ask_demo.network.json", (n) => { desk(n).instructions += " Write to someone@gmail.com."; })],
    ["a phone number", (d) => editJson(d, "demo_desk.network.json", (n) => { worker(n).instructions += " Call 010-1234-5678."; })],
  ],
  "OAW-3.2-10": [
    ["no CORS header on a network file", (d) => editJson(d, "vercel.json", (v) => { v.headers = v.headers.filter((h) => !h.source.includes("network")); })],
    ["no hosting headers at all", (d) => rm(path.join(d, "vercel.json"))],
  ],
  "OAW-3.2-11": [
    ["no sandbox CSP", (d) => editJson(d, "vercel.json", (v) => { v.headers = v.headers.filter((h) => !h.source.includes("sandbox")); })],
    ["a coded-tool bundle", (d) => editJson(d, "agent-manifest.json", (m) => { m.coded_tools = { bundle: "./tools.js" }; })],
  ],
  "OAW-3.3-01": [
    ["no llm_router", (d) => editJson(d, "agent-manifest.json", (m) => { delete m.llm_router; })],
    ["no peer policy", (d) => editJson(d, "agent-manifest.json", (m) => { delete m.peer_policy; })],
    ["a network entry without hocon", (d) => editJson(d, "agent-manifest.json", (m) => { delete m.networks[1].hocon; })],
  ],
  "OAW-3.3-03": [
    ["no links.json", (d) => rm(path.join(d, "links.json"))],
    ["a wrong version", (d) => editJson(d, "links.json", (l) => { l.version = 2; })],
    ["an unknown network", (d) => editJson(d, "links.json", (l) => { l.networks.other = {}; })],
  ],
  "OAW-4-01": [
    ["a plain http router", (d) => editJson(d, "agent-manifest.json", (m) => { m.llm_router.base_url = "http://router.example.com/v1"; })],
    ["no model", (d) => editJson(d, "ask_demo.network.json", (n) => { delete n.llm_config; })],
  ],
  "SUB-02": [
    ["the network file is missing", (d) => rm(path.join(d, "demo_desk.network.json")).then(() => rm(path.join(d, "ask_demo.network.json")))],
  ],
  "SUB-03": [
    ["no runtime", (d) => rm(path.join(d, "runtime"), { recursive: true })],
  ],
};

test("every rule has at least one way to break it", () => {
  assert.deepEqual(Object.keys(BREAKS).sort(), Object.keys(RULES).sort());
});

for (const [id, breaks] of Object.entries(BREAKS)) {
  test(`${id} ${RULES[id].title}`, async () => {
    const good = checkRule(id, await loadSite(GOOD));
    assert.equal(good.ok, true, `the good fixture should pass ${id}: ${good.detail}`);
    for (const [label, mutate] of breaks) {
      const dir = await brokenCopy(mutate);
      const result = checkRule(id, await loadSite(dir));
      assert.equal(result.ok, false, `${id} should fail with ${label}`);
    }
  });
}

test("OAW-2.1-04 a field that goes back to the caller passes when its schema is declared", async () => {
  const dir = await brokenCopy((d) => editJson(d, "demo_desk.network.json", (n) => {
    desk(n).allow.to_upstream = { sly_data: ["answer"] };
    desk(n).function.sly_data_output_schema = { type: "object", properties: { answer: { type: "object", properties: { text: { type: "string" } } } } };
  }));
  const result = checkRule("OAW-2.1-04", await loadSite(dir));
  assert.equal(result.ok, true, result.detail);
});
