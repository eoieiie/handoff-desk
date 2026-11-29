// A fake web for runtime tests: two desk sites and two routers behind a stub fetch.
// Every request is recorded (URL, origin, Authorization header, credentials mode), so a
// test can prove where the key went and what reached each origin. No model is called:
// the router answers from a script.

export class FakeWeb {
  static CALLER = "https://desk-a.test";
  static PEER = "https://desk-b.test";
  static ROUTER = "https://router.test/v1";
  static PEER_ROUTER = "https://router.desk-b.test/v1";
  // A canary: it must show up only in requests to the router the visitor chose.
  static KEY = "sk-test-canary-7f3a9c2e5b1d4f60";
  static REQUEST = "Please review the launch post by Friday.";

  constructor(script = {}) {
    // agent name -> the tool each of its model calls asks for, in order, before it answers
    this.script = script;
    this.files = new Map();
    this.requests = [];
    this.unexpected = [];
    this.saved = null;
  }

  // An agent whose instructions start with its name, so the scripted router knows it.
  static agent(name, tools = [], extra = {}) {
    return {
      name,
      function: {
        description: `The ${name} agent.`,
        parameters: {
          type: "object",
          properties: { request: { type: "string", description: "The request in plain language." } },
          required: ["request"],
        },
      },
      instructions: `Agent ${name}. Answer the request.`,
      tools,
      ...extra,
    };
  }

  static network(agents, extra = {}) {
    return { metadata: { description: "Test network." }, llm_config: { model_name: "test-model" }, ...extra, tools: agents };
  }

  static manifest(names, { allowedPeers = [], router = FakeWeb.ROUTER, extra = {} } = {}) {
    return {
      brand: "Test desk",
      networks: names.map((name) => ({ name, hocon: `./${name}.network.json` })),
      llm_router: { base_url: router, byok_router: router, mock: false },
      allowed_peers: allowedPeers,
      peer_policy: { mode: "closed" },
      deployment: { mode: "static" },
      ...extra,
    };
  }

  // Publish a site: its manifest and one file per network.
  serve(origin, manifest, networks) {
    this.files.set(`${origin}/agent-manifest.json`, manifest);
    for (const [name, network] of Object.entries(networks)) {
      this.files.set(`${origin}/${name}.network.json`, network);
    }
    return this;
  }

  install() {
    this.saved = globalThis.fetch;
    globalThis.fetch = (input, init) => this.fetch(input, init);
  }

  restore() {
    globalThis.fetch = this.saved;
  }

  async fetch(input, init = {}) {
    const url = new URL(String(input?.url ?? input)).href;
    const headers = new Headers(init.headers || {});
    this.requests.push({
      url,
      origin: new URL(url).origin,
      method: init.method || "GET",
      authorization: headers.get("authorization"),
      credentials: init.credentials ?? null,
      body: typeof init.body === "string" ? init.body : "",
    });
    if (url === `${FakeWeb.ROUTER}/chat/completions` || url === `${FakeWeb.PEER_ROUTER}/chat/completions`) {
      return this.chat(init);
    }
    if (this.files.has(url)) {
      return new Response(JSON.stringify(this.files.get(url)), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (!url.endsWith("/links.json")) this.unexpected.push(url);
    return new Response("Not found", { status: 404 });
  }

  chat(init) {
    const body = JSON.parse(init.body);
    const match = /^Agent (\w+)\./.exec(String(body.messages?.[0]?.content ?? ""));
    const agent = match ? match[1] : "unknown";
    const done = (body.messages || []).filter((m) => m.role === "tool").length;
    const next = (this.script[agent] || [])[done];
    if (next === undefined) return FakeWeb.reply({ content: `${agent} answer` }, "stop");
    const offered = (body.tools || []).some((t) => t.function?.name === next);
    if (!offered) return new Response(`The script calls ${next}, but ${agent} does not have it.`, { status: 500 });
    return FakeWeb.reply({
      tool_calls: [{ index: 0, id: `call_${agent}_${done}`, function: { name: next, arguments: JSON.stringify({ request: FakeWeb.REQUEST }) } }],
    }, "tool_calls");
  }

  static reply(delta, finishReason) {
    const chunk = { model: "scripted", choices: [{ index: 0, delta, finish_reason: finishReason }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  chatRequests() {
    return this.requests.filter((r) => r.url.endsWith("/chat/completions"));
  }

  requestsTo(origin) {
    return this.requests.filter((r) => r.origin === origin);
  }
}
