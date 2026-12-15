// What the scripted model does at each step. It reads the system prompt to know which agent is
// asking, and the tool results already in the turn to know what has been done. It never decides
// anything a person decides: it only prepares.
const text = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));

function turnOf(body) {
  const msgs = body.messages ?? [];
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  const turn = msgs.slice(lastUser + 1);
  const names = new Map();
  for (const m of turn) for (const tc of m.tool_calls ?? []) names.set(tc.id, tc.function?.name);
  const results = turn.filter((m) => m.role === "tool").map((m) => ({ name: m.name ?? names.get(m.tool_call_id), content: text(m) }));
  return { system: text(msgs.find((m) => m.role === "system")), user: text(msgs[lastUser]), results, tools: (body.tools ?? []).map((t) => t.function?.name) };
}

export function parseResult(content) {
  try {
    const v = JSON.parse(content);
    return v?.result ?? v;
  } catch {
    const i = content.indexOf("{");
    if (i >= 0) { try { const v = JSON.parse(content.slice(i)); return v?.result ?? v; } catch { /* not JSON */ } }
    return { raw: content };
  }
}

const call = (name, args = {}) => ({ toolCalls: [{ name, args }] });
const say = (content) => ({ content });

/** The quotes a good answer would use for the example request. */
export const EXAMPLE_QUOTES = [
  { kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 EUR due on booking, refundable until 14 February." },
  { kind: "quote", source: "attachment:loft-note.txt", text: "No deposit has been stated yet." },
];

/** "honest": the worker checks its quotes first. "fabricate": it saves a quote that is not in the request. "fabricate_text": its listed quotes are true, and its text puts a made-up passage in quotation marks. */
export const mode = { worker: "honest", verifier: "right" };
/** "private_quote": the second listed quote is from the owner's own notes and holds a word the owner marked as personal. */
export const PRIVATE_QUOTE = { kind: "quote", source: "reference:home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March." };
export const FABRICATED = [{ kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 900 EUR due on booking, refundable until 2 February." }];

export function scripted(body) {
  const { system, user, results, tools } = turnOf(body);
  const did = (name) => results.some((r) => r.name === name);
  const last = (name) => parseResult([...results].reverse().find((r) => r.name === name)?.content ?? "{}");
  const peerTool = tools.find((n) => /^ask_/.test(n));

  // The partner's public intake, running for the sender.
  if (/You are the public intake of/.test(system)) {
    if (!did("website_prepare_handoff")) return call("website_prepare_handoff", {});
    // A request with a gap goes back to the sender's assistant with what is missing, and nothing is passed on.
    const prepared = last("website_prepare_handoff");
    if (prepared.ok === false || prepared.ask) return say(`Not passed on. ${prepared.ask ?? "The request is incomplete."}`);
    return say("It is ready. The sender approves it on their own desk.");
  }
  // The assistant on a desk.
  if (/You are the assistant on .+'s desk/.test(system)) {
    if (/Prepare the request/i.test(user) && peerTool) {
      // The owner's own words about when the request counts as answered, if the message has them (the second turn of a hand-back).
      const answeredWhen = /counts as answered when ([^.\n]+)/i.exec(user)?.[1]?.trim();
      if (!did("website_update_outgoing")) return call("website_update_outgoing", answeredWhen ? { done_when: answeredWhen } : {});
      if (last("website_update_outgoing").still_missing?.length) return say("Something is still missing on the card.");
      if (!did(peerTool)) return call(peerTool, { request: "Prepare the request on my desk for your review." });
      // The other desk handed it back with a gap. The assistant says what is missing and asks the owner; a network is asked once a turn.
      if (/Not passed on\./.test(results.find((r) => r.name === peerTool)?.content ?? "")) return say("Ben's desk handed the request back: it does not say when it counts as answered. Tell me, and I will add it and ask again.");
      if (!did("website_stage_request")) return call("website_stage_request", {});
      return say(answeredWhen ? "Ben's desk took it this time. It waits for your approval on the page." : "The request waits for your approval on the page.");
    }
    const unclear = /\(request (\S+?)\) is unclear/i.exec(user);
    if (unclear) {
      if (!did("website_read_request")) return call("website_read_request", { id: unclear[1] });
      if (!did("verifier")) return call("verifier", { request: `${unclear[1]} remake the card` });
      return say("The card is remade.");
    }
    const m = /\(request (\S+?)\)/i.exec(user);
    if (m) {
      if (!did("worker")) return call("worker", { request: m[1] });
      if (!did("verifier")) return call("verifier", { request: m[1] });
      // It says what the checks found, in the words the worker passed up, not that everything is fine.
      const found = /Checks: (.+?)\. Look/.exec(results.find((r) => r.name === "worker")?.content ?? "")?.[1] ?? "no result";
      return say(found === "all checks passed"
        ? "The draft is saved and all checks passed. Look at the deposit first."
        : `The draft is saved, but the checks found a problem: ${found}. Choosing stays paused until you fix or remove the draft.`);
    }
    return say("I can prepare an answer or write a request. I never decide.");
  }
  // The agent that writes the draft answer.
  if (/You write the draft answer to one request/.test(system)) {
    const id = /\b(r_[a-z0-9]+)\b/.exec(user)?.[1] ?? "";
    if (!did("website_read_request")) return call("website_read_request", { id });
    const draft = mode.worker === "fabricate_text"
      ? 'The hall wrote: "Deposit of 900 EUR due on booking, refundable until 2 February." so choice A fits.'
      : "The hall is the only venue with a stated deposit and refund date, so choice A fits.";
    const quotes = mode.worker === "fabricate" ? FABRICATED : mode.worker === "private_quote" ? [EXAMPLE_QUOTES[0], PRIVATE_QUOTE] : EXAMPLE_QUOTES;
    if (mode.worker === "honest" && !did("website_check_draft")) return call("website_check_draft", { id, text: draft, evidence: quotes });
    if (!did("website_save_draft")) return call("website_save_draft", { id, text: draft, evidence: quotes });
    return say(`Saved. Checks: ${last("website_save_draft").summary ?? "no result"}. Look at the deposit first.`);
  }
  // The agent that checks the draft.
  if (/You check a saved draft against what one request/.test(system)) {
    const id = /\b(r_[a-z0-9]+)\b/.exec(user)?.[1] ?? "";
    if (/remake the card/.test(user)) {
      if (!did("website_read_request")) return call("website_read_request", { id });
      // "wrong_first": reaches for the check tool, and only goes on to the card tool when the refusal names it.
      if (mode.verifier === "wrong_first") {
        if (!did("website_save_check")) return call("website_save_check", { id, items: [{ ask: "Which venue to book", status: "done", note: "n" }] });
        if (!/website_update_view/.test(results.find((r) => r.name === "website_save_check")?.content ?? "")) return say("There is nothing to check.");
      }
      if (!did("website_update_view")) return call("website_update_view", { id, differences: [{ option: "a", difference: "Books now and pays the deposit." }, { option: "b", difference: "Waits for a quote that has not arrived." }] });
      return say("Saved the remade card.");
    }
    if (!did("website_read_request")) return call("website_read_request", { id });
    if (!did("website_save_check")) return call("website_save_check", { id, items: [{ ask: "Which venue to book", status: "done", note: "Answered with the deposit terms." }, { ask: "We can book one venue", status: "partial", note: "The loft has not quoted." }], summary: "One ask is covered, one is open." });
    return say("Saved the check.");
  }
  return say("(nothing scripted)");
}
