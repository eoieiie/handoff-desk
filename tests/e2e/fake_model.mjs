// A scripted stand-in for a model provider. It speaks the same chat-completions stream a real
// provider does (server-sent events with tool calls), so the real runtime, the real networks
// and the real page run unchanged. Only the model's choices are scripted.
import http from "node:http";

const readBody = (req) => new Promise((resolve, reject) => {
  const parts = [];
  req.on("data", (c) => parts.push(c));
  req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
  req.on("error", reject);
});

/**
 * @param {{ port: number, host?: string, respond: (body: object, entry: object) => ({ content?: string, toolCalls?: { name: string, args?: object }[] } | undefined) }} options
 * @returns {Promise<{ log: object[], close: () => Promise<void> }>} `log` holds every request: its key header and body.
 */
export async function startFakeModel({ port, host = "127.0.0.1", respond }) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const path = new URL(req.url, "http://x").pathname;
    if (req.method === "GET" && path.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: process.env.E2E_MODEL_NAME ?? "example-model", object: "model" }] }));
      return;
    }
    if (req.method === "POST" && path.endsWith("/chat/completions")) {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { res.writeHead(400); res.end(); return; }
      const entry = { n: log.length + 1, auth: String(req.headers.authorization ?? ""), body };
      log.push(entry);
      const answer = (await respond(body, entry)) ?? { content: "(nothing scripted for this turn)" };
      const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: `chatcmpl-${entry.n}`, object: "chat.completion.chunk", created: 0, model: body.model ?? "example-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if (body.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: `chatcmpl-${entry.n}`, object: "chat.completion", model: body.model ?? "example-model", choices: [{ index: 0, finish_reason: answer.toolCalls?.length ? "tool_calls" : "stop", message: { role: "assistant", content: answer.content ?? "", tool_calls: (answer.toolCalls ?? []).map((tc, i) => ({ id: `call_${entry.n}_${i}`, type: "function", function: { name: tc.name, arguments: tc.rawArgs ?? JSON.stringify(tc.args ?? {}) } })) } }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(chunk({ role: "assistant", content: "" }));
      if (answer.content) res.write(chunk({ content: answer.content }));
      (answer.toolCalls ?? []).forEach((tc, i) => {
        res.write(chunk({ tool_calls: [{ index: i, id: `call_${entry.n}_${i}`, type: "function", function: { name: tc.name, arguments: tc.rawArgs ?? JSON.stringify(tc.args ?? {}) } }] }));
      });
      res.write(chunk({}, answer.toolCalls?.length ? "tool_calls" : "stop"));
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  return { log, close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}
