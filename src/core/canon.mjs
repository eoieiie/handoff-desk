// Canonical JSON and SHA-256 fingerprints. Runs unchanged in the browser and in Node.

function sortValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonicalize: a number is not finite");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : sortValue(item)));
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortValue(value[key]);
    }
    return out;
  }
  throw new TypeError(`canonicalize: cannot write a ${typeof value}`);
}

/** Same value, same text: keys sorted, no spaces. */
export function canonicalize(value) {
  return JSON.stringify(sortValue(value));
}

/** SHA-256 of a string, as 64 lowercase hex characters. */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Fingerprint of any JSON value: SHA-256 of its canonical text. */
export async function fingerprint(value) {
  return sha256Hex(canonicalize(value));
}
