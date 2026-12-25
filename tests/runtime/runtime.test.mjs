// Runtime tests named by spec rule. They run the browser runtime's Engine in Node behind
// a fake web (tests/runtime/fake_web.mjs): two desk sites, two routers, a canary key.
// Tests marked { todo: "R<n>" } prove a gap in the reference runtime; the fix R<n> is
// listed in spec/design.md section 5. They turn into normal tests once the fix lands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../../runtime/engine.js";
import { LlmClient } from "../../runtime/llm.js";
import { OpenRouterConnect } from "../../runtime/openrouter-connect.js";
import { FakeWeb } from "./fake_web.mjs";

const { CALLER, PEER, ROUTER, PEER_ROUTER, KEY, REQUEST, agent, network, manifest } = Object.assign(FakeWeb, {
  agent: FakeWeb.agent,
  network: FakeWeb.network,
  manifest: FakeWeb.manifest,
});

const PEER_NETWORK_URL = `${PEER}/ask_b`;

async function runTurn(web, { onConsent } = {}) {
  web.install();
  try {
    const engine = new Engine({ originUrl: CALLER, byokKey: KEY });
    if (onConsent) engine.onConsent = onConsent;
    try {
      const result = await engine.runTurn(REQUEST);
      return { result, error: null };
    } catch (error) {
      return { result: null, error };
    }
  } finally {
    web.restore();
  }
}

// Desk A's front agent asks desk B's public intake network; desk B names its own router.
function twoDesks(script = { front: ["ask_b"] }) {
  const web = new FakeWeb(script);
  web.serve(CALLER, manifest(["desk_a"], { allowedPeers: [PEER] }), {
    desk_a: network([agent("front", [PEER_NETWORK_URL])], { link_labels: { [PEER_NETWORK_URL]: "Desk B" } }),
  });
  web.serve(PEER, manifest(["ask_b"], { router: PEER_ROUTER }), {
    ask_b: network([agent("ask_b", [])]),
  });
  return web;
}

function oneDesk(desk) {
  const web = new FakeWeb({ front: ["helper", "helper"] });
  web.serve(CALLER, manifest(["desk_a"]), { desk_a: desk });
  return web;
}

test("OAW-3.1-01a a malformed network is rejected before any model call", async () => {
  const web = oneDesk(network([]));
  const { error, result } = await runTurn(web);
  assert.ok(error || /error|invalid|empty/i.test(String(result?.text)), "the turn should fail");
  assert.equal(web.chatRequests().length, 0);
});

test("OAW-3.1-01b a network with two agents of the same name is rejected before any model call", async () => {
  const web = oneDesk(network([agent("front", ["helper"]), agent("helper"), agent("helper")]));
  const { error, result } = await runTurn(web);
  assert.ok(error || /duplicate|twice/i.test(String(result?.text)), "the turn should fail");
  assert.equal(web.chatRequests().length, 0);
});

test("OAW-3.1-01c a reference to a missing agent is rejected before any model call", async () => {
  const web = oneDesk(network([agent("front", ["ghost"])]));
  const { error, result } = await runTurn(web);
  assert.ok(error || /missing|ghost/i.test(String(result?.text)), "the turn should fail");
  assert.equal(web.chatRequests().length, 0);
});

test("OAW-3.1-07 calling the same agent twice is not a cycle", async () => {
  const web = oneDesk(network([agent("front", ["helper"]), agent("helper")]));
  const { error, result } = await runTurn(web);
  assert.equal(error, null);
  assert.equal(result.text, "front answer");
  const helperCalls = web.chatRequests().filter((r) => r.body.includes("Agent helper."));
  assert.equal(helperCalls.length, 2);
});

test("OAW-3.2-03 a peer runs on the caller's router and its site never receives the key", async () => {
  const web = twoDesks();
  const { error, result } = await runTurn(web);
  assert.equal(error, null);
  assert.equal(result.text, "front answer");
  const peerAgentCalls = web.chatRequests().filter((r) => r.body.includes("Agent ask_b."));
  assert.ok(peerAgentCalls.length > 0, "the peer network should have run");
  for (const r of peerAgentCalls) assert.equal(new URL(r.url).origin, new URL(ROUTER).origin);
  for (const r of web.requestsTo(PEER)) {
    assert.equal(r.authorization, null, `${r.url} got an Authorization header`);
    assert.ok(!r.url.includes(KEY) && !r.body.includes(KEY), `${r.url} carries the key`);
  }
  for (const r of web.chatRequests()) assert.equal(r.authorization, `Bearer ${KEY}`);
  assert.deepEqual(web.unexpected, []);
});

test("OAW-4-04 a peer manifest cannot change the router", async () => {
  const web = twoDesks();
  await runTurn(web);
  assert.equal(web.requestsTo(new URL(PEER_ROUTER).origin).length, 0, "the peer's router was contacted");
});

test("OAW-3.2-05 a network name that is not in the peer's manifest fails", async () => {
  const web = new FakeWeb({ front: ["missing_net"] });
  web.serve(CALLER, manifest(["desk_a"], { allowedPeers: [PEER] }), {
    desk_a: network([agent("front", [`${PEER}/missing_net`])], { link_labels: { [`${PEER}/missing_net`]: "Desk B" } }),
  });
  web.serve(PEER, manifest(["ask_b"]), { ask_b: network([agent("ask_b")]) });
  await runTurn(web);
  assert.ok(!web.requests.some((r) => r.url.endsWith("/ask_b.network.json")), "another network was fetched instead");
  assert.equal(web.chatRequests().filter((r) => r.body.includes("Agent ask_b.")).length, 0);
});

test("OAW-3.2-04a when the visitor declines, nothing reaches the peer", async () => {
  const web = twoDesks();
  const { error } = await runTurn(web, { onConsent: async () => "decline" });
  assert.equal(error, null);
  assert.equal(web.requestsTo(PEER).length, 0);
});

test("OAW-3.2-04b a consent hook that gives no answer does not allow contact", async () => {
  const web = twoDesks();
  await runTurn(web, { onConsent: async () => undefined });
  assert.equal(web.requestsTo(PEER).length, 0, "the runtime treated no answer as allow");
});

test("OAW-3.4-02 requests for public agent files carry no credentials", async () => {
  const web = twoDesks();
  await runTurn(web);
  const publicFiles = web.requests.filter((r) => /agent-manifest\.json$|\.network\.json$|links\.json$/.test(r.url));
  assert.ok(publicFiles.length > 0);
  for (const r of publicFiles) assert.equal(r.credentials, "omit", `${r.url} was fetched with credentials ${r.credentials}`);
});

test("a connected OpenRouter setup sends a free fallback model, puts a slow one last and asks for low reasoning effort, and a model the visitor picks is sent alone", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response('data: {"model":"m","choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  };
  try {
    const messages = [{ role: "user", content: "hi" }];
    const openRouter = new LlmClient({ baseUrl: OpenRouterConnect.ROUTER, apiKey: KEY });
    await openRouter.chat({ model: OpenRouterConnect.MODEL, messages });
    await openRouter.chat({ model: "google/gemma-4-31b-it", messages });
    await new LlmClient({ baseUrl: "https://router.example/v1", apiKey: KEY }).chat({ model: OpenRouterConnect.MODEL, messages });
  } finally {
    globalThis.fetch = realFetch;
  }
  const { MODEL, MODEL_OPTIONS } = OpenRouterConnect;
  assert.deepEqual(sent.map(({ model, models, provider, reasoning }) => ({ model, models, provider, reasoning })), [
    { model: MODEL, ...MODEL_OPTIONS },
    { model: "google/gemma-4-31b-it", models: undefined, provider: undefined, reasoning: undefined },
    { model: MODEL, models: undefined, provider: undefined, reasoning: undefined },
  ]);
  assert.ok([MODEL, ...MODEL_OPTIONS.models].every((id) => id.endsWith(":free")), "a connected setup must stay free");
  assert.deepEqual(MODEL_OPTIONS.provider, { sort: { by: "throughput", partition: "none" }, preferred_max_latency: 8 });
});
