// Handoff links. A request or a reply travels as text that a person carries:
//   #h=v1.<body length>.<SHA-256 of the whole text, 64 hex characters>.<deflate + base64url body>
// The length up front lets the receiving desk say "812 of 1,240 characters arrived" when a
// chat app cuts the link short. The fingerprint is checked in full before anything is added: a link that changed on the way is refused.
import { canonicalize, sha256Hex } from "./canon.mjs";

// Sizes a handoff keeps to when it is opened. The biggest request (a 20,000-character text and five 20,000-character
// files) is about 120,000 characters, so these leave room. A link that is bigger, or that unpacks to more, is refused
// before it is unpacked in full, so a small link cannot make this desk work through something huge.
export const MAX_LINK_CHARS = 400_000;
export const MAX_UNPACKED_BYTES = 1_000_000;
export const MAX_FILE_CHARS = 1_000_000;

const LINK_RE = /^v1\.(\d{1,9})\.([0-9a-f]{64})\.([A-Za-z0-9_-]*)/;

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function pipe(bytes, stream) {
  const piped = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

/** Unpack with a ceiling: reading stops, and the rest is dropped, the moment the result passes `limit` bytes. */
async function unpack(bytes, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new RangeError("too big");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/**
 * Turn a request or reply into a link fragment.
 * @returns {{hash: string, fingerprint: string, length: number}}
 */
export async function encodeHandoff(payload) {
  const json = canonicalize(payload);
  const fingerprint = await sha256Hex(json);
  const body = toBase64Url(await pipe(new TextEncoder().encode(json), new CompressionStream("deflate-raw")));
  return { hash: `#h=v1.${body.length}.${fingerprint}.${body}`, fingerprint, length: body.length };
}

/** Find the part after "#h=" in a pasted link, a full address or the fragment alone. */
export function extractFragment(input) {
  const text = String(input ?? "").trim();
  const at = text.indexOf("h=v1.");
  if (at < 0) return null;
  return text.slice(at + 2);
}

/**
 * Open a handoff link. Never throws.
 * @returns {Promise<{ok: true, payload: object, fingerprint: string} | {ok: false, reason: string, got?: number, expected?: number}>}
 */
export async function decodeHandoff(input) {
  const fragment = extractFragment(input);
  if (!fragment) return { ok: false, reason: "format" };
  const m = LINK_RE.exec(fragment);
  if (!m) return { ok: false, reason: "format" };
  const expected = Number(m[1]);
  const body = m[3];
  if (expected > MAX_LINK_CHARS || body.length > MAX_LINK_CHARS) return { ok: false, reason: "too_big", got: body.length, expected };
  if (body.length < expected) return { ok: false, reason: "truncated", got: body.length, expected };
  if (body.length > expected) return { ok: false, reason: "format", got: body.length, expected };
  let json;
  try {
    json = new TextDecoder("utf-8", { fatal: true }).decode(await unpack(fromBase64Url(body), MAX_UNPACKED_BYTES));
  } catch (error) {
    return { ok: false, reason: error instanceof RangeError && error.message === "too big" ? "too_big" : "corrupt" };
  }
  let payload;
  try {
    payload = JSON.parse(json);
  } catch {
    return { ok: false, reason: "corrupt" };
  }
  const fingerprint = await sha256Hex(canonicalize(payload));
  if (fingerprint !== m[2]) return { ok: false, reason: "fingerprint" };
  return { ok: true, payload, fingerprint };
}

/** The same handoff as a file, for texts too long for a chat message. */
export async function toHandoffFile(payload) {
  const { fingerprint } = await encodeHandoff(payload);
  return JSON.stringify({ format: "handoff-desk/v1", fingerprint, payload }, null, 2);
}

/** Read a handoff file. Never throws. */
export async function fromHandoffFile(text) {
  if (typeof text === "string" && text.length > MAX_FILE_CHARS) return { ok: false, reason: "too_big" };
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, reason: "corrupt" };
  }
  if (doc?.format !== "handoff-desk/v1" || typeof doc.fingerprint !== "string" || typeof doc.payload !== "object" || doc.payload === null) {
    return { ok: false, reason: "format" };
  }
  const fingerprint = await sha256Hex(canonicalize(doc.payload));
  if (fingerprint !== doc.fingerprint) return { ok: false, reason: "fingerprint" };
  return { ok: true, payload: doc.payload, fingerprint };
}

/** One plain sentence for the receiver when a link does not open. */
export function describeLinkFailure(result) {
  switch (result.reason) {
    case "truncated":
      return `Only ${result.got.toLocaleString("en-US")} of ${result.expected.toLocaleString("en-US")} characters arrived. Ask the sender for the file instead.`;
    case "too_big":
      return "This handoff is too big to be a request or a reply, so nothing was added. Ask the sender for a shorter one.";
    case "fingerprint":
      return "The text changed on the way, so nothing was added. Ask the sender to send it again.";
    case "corrupt":
      return "The link could not be read. Ask the sender to send it again.";
    default:
      return "This is not a handoff link.";
  }
}
