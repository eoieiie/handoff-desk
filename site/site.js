// Mounts the desk's assistant next to the desk's screens. Loaded by index.html as a module.
// It points the runtime at this folder, so the manifest, networks and actions load from the same
// place as the page, and it hands the request being written to each turn as private context.
import { desk, ready, OWNER } from "./js/desk-instance.js";

// The sentence an assistant says about a request that waits in the approval queue. It is true only until the person acts.
const APPROVAL_LINE = /[^.!?\n]*\b(?:waits?|waiting|awaits?|awaiting|needs?|pending)\b[^.!?\n]*\bapproval\b[^.!?\n]*[.!?]?/i;
const NOT_A_REPLY = /ns-(?:turn-status|consent|linker|action-window)/;

export class AssistantMount {
  static engine = null;
  /** Requests the assistant put in the approval queue that no chat line is tied to yet, oldest first. */
  static stagedIds = [];
  static syncing = Promise.resolve();

  static GREETING = `I help ${OWNER.name} get requests ready to decide, and write the card for a request ${OWNER.name} wants to send. I cannot accept, approve, decline or send anything: only ${OWNER.name} can, with the buttons on this page.`;

  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      await ready;
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", { originUrl: siteBase, sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href });
      AssistantMount.engine = booted.engine;
      AssistantMount.carryRequestAsPrivateContext(booted.engine);
      AssistantMount.keepStatusLinesTrue();
      AssistantMount.showOneModelName(booted.engine);
      const needsKey = !booted.engine.mockLLM && !booted.engine.publisherFundedLLM && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey ? "The assistant needs your AI provider key. Add it in the model settings. Everything else works without it." : "Assistant connected to this desk.";
      if (!needsKey) AssistantMount.greet();
      globalThis.dispatchEvent?.(new CustomEvent("assistant-ready", { detail: { needsKey } }));
      return booted.engine;
    } catch (error) {
      status.textContent = "The assistant could not load. The desk works without it.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Every turn carries the request being written as private context. It stays in this page's memory,
   * no model reads it, and it goes on only to a desk the person allows on a consent card (OAW-6-06).
   */
  static carryRequestAsPrivateContext(engine) {
    const runTurn = engine.runTurn.bind(engine);
    engine.runTurn = async (text, options = {}) => {
      const outgoing = await desk.composeArgs();
      return runTurn(text, { ...options, slyData: { ...(options.slyData ?? {}), outgoing } });
    };
  }

  /** Called by the action that puts a request in the approval queue. */
  static noteStaged(id) {
    AssistantMount.stagedIds.push(id);
  }

  /** What the chat line about a request says once the request has moved on. */
  static lineFor(original, item) {
    const peer = item.request?.to?.name ?? "the other desk";
    const now = {
      approved: `Approved. The link has not been copied for ${peer} yet.`,
      sent: `${item.release?.how === "file" ? "File saved" : "Link copied"} for ${peer}. Waiting for the answer; arrival is not confirmed.`,
      done: `${peer}'s answer has arrived.`,
      declined: `${peer} declined the request.`,
      discarded: "Discarded. Nothing was sent.",
    }[item.status];
    if (!now) return original;
    return APPROVAL_LINE.test(original) ? original.replace(APPROVAL_LINE, now).replace(/\s{2,}/g, " ").trim() : `${original} ${now}`;
  }

  /**
   * "It waits for your approval" is true when the assistant says it and false once the person has approved, sent
   * or received the answer. Each time the desk changes, the chat line that said it is brought up to date, so the
   * chat never disagrees with the card beside it. The request text itself is never touched.
   */
  static keepStatusLinesTrue() {
    const sync = async () => {
      for (const node of document.querySelectorAll("#ns-msgs .ns-msg.bot")) {
        if (!node.dataset.requestId) {
          if (NOT_A_REPLY.test(node.className) || !APPROVAL_LINE.test(node.textContent ?? "")) continue;
          const id = AssistantMount.stagedIds.shift();
          if (!id) continue;
          node.dataset.requestId = id;
          node.dataset.original = node.textContent;
        }
        const item = await desk.getItem(node.dataset.requestId);
        if (!item) continue;
        const text = AssistantMount.lineFor(node.dataset.original, item);
        if (node.textContent !== text) node.textContent = text;
      }
    };
    globalThis.addEventListener("desk-changed", () => { AssistantMount.syncing = AssistantMount.syncing.then(sync).catch(() => {}); });
  }

  /**
   * The assistant's model is named in one way on every screen: "Model: <name>", before the first answer and after it.
   * A mock model or a routing error keeps exactly the words the runtime gives it.
   */
  static showOneModelName(engine) {
    const badge = document.querySelector("#agent-app .ns-llmbadge");
    if (!badge) return;
    const apply = () => {
      const state = ["pending", "real"].find((name) => badge.classList.contains(name));
      if (!state) return;
      const named = /\(([^)]+)\)\s*$/.exec(badge.textContent ?? "")?.[1];
      const text = `Model: ${named ?? engine.modelOverride ?? "set in the settings"}`;
      if (badge.textContent !== text) badge.textContent = text;
    };
    new MutationObserver(apply).observe(badge, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    apply();
  }

  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) first.textContent = AssistantMount.GREETING;
  }

  /** Type a message into the chat as the person would, and send it. */
  static say(text) {
    const input = document.querySelector("#ns-input");
    const send = document.querySelector("#ns-send");
    if (!input || !send) return false;
    input.value = text;
    send.click();
    return true;
  }
}

if (typeof window !== "undefined") {
  globalThis.AssistantMount = AssistantMount;
  await AssistantMount.start();
}
