// Mounts the desk's assistant next to the desk's screens. Loaded by index.html as a module.
// It points the runtime at this folder, so the manifest, networks and actions load from the same
// place as the page, and it hands the request being written to each turn as private context.
import { desk, ready, OWNER } from "./js/desk-instance.js";

export class AssistantMount {
  static engine = null;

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
