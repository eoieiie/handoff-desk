// The one desk of this page. The page's screens and the agents' actions import this same module,
// so they share one desk and one log (the actions must import it by the same URL the page uses).
import { Desk } from "../core/desk.mjs";
import { IdbStore, MemoryStore } from "../core/store.mjs";
import { OWNER, PEERS, REVIEW, BUILD } from "./config.js";

const hasIdb = typeof indexedDB !== "undefined";
export const store = hasIdb ? new IdbStore(`handoff-desk-${OWNER.id}`) : new MemoryStore();
export const desk = new Desk({ store, owner: { name: OWNER.name, id: OWNER.id, origin: OWNER.origin, tz: OWNER.tz }, review: REVIEW });
export const ready = desk.init();
desk.onChange = () => globalThis.dispatchEvent?.(new Event("desk-changed"));

/** The person at this desk. Only the page's buttons use it; the agents' actions never import it. */
export const PERSON = Object.freeze({ kind: "human", name: OWNER.name });

export { OWNER, PEERS, REVIEW, BUILD };
