// The activity log. Every change is one line, and every line holds the hash of the line
// before it, so a line changed or removed outside the app shows up when the desk opens
// (LEDG-01). Undo adds a line that cancels an earlier one; it never deletes (LEDG-02).
import { canonicalize, sha256Hex } from "./canon.mjs";

export const GENESIS = "0".repeat(64);

/**
 * Build the next line.
 * @param {object | null} prev the last line, or null for the first
 * @param {{at: string, actor: {kind: "human" | "agent" | "system", name: string}, type: string, item?: string | null, data?: object}} fields
 */
export async function makeEntry(prev, { at, actor, type, item = null, data = {} }) {
  const body = {
    seq: prev ? prev.seq + 1 : 1,
    at,
    actor: { kind: actor.kind, name: actor.name },
    type,
    item,
    data_hash: await sha256Hex(canonicalize(data)),
    prev_hash: prev ? prev.hash : GENESIS,
  };
  return { ...body, hash: await sha256Hex(canonicalize(body)), data };
}

/**
 * Check a whole log.
 * @returns {Promise<{ok: true} | {ok: false, seq: number, reason: string}>}
 */
export async function verifyChain(entries) {
  let prev = null;
  for (const entry of entries) {
    const { hash, data, ...body } = entry;
    if (body.seq !== (prev ? prev.seq + 1 : 1)) return { ok: false, seq: body.seq, reason: "a line is missing or out of order" };
    if (body.prev_hash !== (prev ? prev.hash : GENESIS)) return { ok: false, seq: body.seq, reason: "the link to the line before is broken" };
    if (body.data_hash !== (await sha256Hex(canonicalize(data ?? {})))) return { ok: false, seq: body.seq, reason: "the details of a line were changed" };
    if (hash !== (await sha256Hex(canonicalize(body)))) return { ok: false, seq: body.seq, reason: "a line was changed" };
    prev = entry;
  }
  return { ok: true };
}

/** Plain words for each line type, for the activity view. */
export const ENTRY_TEXT = {
  received: "Received a request",
  opened_reply: "Opened a reply",
  staged: "Prepared a request to send",
  accepted: "Accepted the request",
  declined: "Declined the request",
  draft_saved: "A draft was saved for review",
  draft_edited: "The draft was edited",
  card_opened: "Opened a decision card",
  card_decided: "Decided on a card",
  card_undecided: "Could not decide yet",
  approved: "Approved",
  approval_voided: "Approval no longer applies",
  undone: "Undid the approval",
  sent_back: "Sent back to the agent",
  link_released: "Copied the link or saved the file",
  settings_changed: "Changed settings",
  override: "Sent despite a warning",
  import: "Restored a backup",
  card_remade: "The card was remade",
  check_saved: "A check of the draft was saved",
  compose_edited: "Edited the request being written",
  compose_attached: "Attached material to the request",
  compose_detached: "Took material off the request",
  compose_cleared: "Cleared the request being written",
  correction_started: "Started a correction",
  discarded: "Discarded a request",
};
