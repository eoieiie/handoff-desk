// Handoff links. A request or a reply travels as text that a person carries:
//   #h=v1.<body length>.<SHA-256 of the whole text, 64 hex characters>.<deflate + base64url body>
// The length up front lets the receiving desk say "812 of 1,240 characters arrived" when a
// chat app cuts the link short. The fingerprint is checked in full before anything is added: a link that changed on the way is refused.
import { canonicalize, sha256Hex } from "./canon.mjs";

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
  if (body.length < expected) return { ok: false, reason: "truncated", got: body.length, expected };
  if (body.length > expected) return { ok: false, reason: "format", got: body.length, expected };
  let json;
  try {
    json = new TextDecoder("utf-8", { fatal: true }).decode(await pipe(fromBase64Url(body), new DecompressionStream("deflate-raw")));
  } catch {
    return { ok: false, reason: "corrupt" };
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
    case "fingerprint":
      return "The text changed on the way, so nothing was added. Ask the sender to send it again.";
    case "corrupt":
      return "The link could not be read. Ask the sender to send it again.";
    default:
      return "This is not a handoff link.";
  }
}
