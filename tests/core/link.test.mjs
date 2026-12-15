import test from "node:test";
import assert from "node:assert/strict";
import { encodeHandoff, decodeHandoff, extractFragment, toHandoffFile, fromHandoffFile, describeLinkFailure } from "../../src/core/link.mjs";
import { fingerprint } from "../../src/core/canon.mjs";
import { goodRequest, seeded } from "./helpers.mjs";

test("TEXT-02a a link opens to exactly what was sent, with the same fingerprint", async () => {
  const payload = goodRequest({ text: "Ünïcödé 한국어 and emoji 🙂 stay whole.\nSecond line." });
  const { hash, fingerprint: fp } = await encodeHandoff(payload);
  const opened = await decodeHandoff(`https://desk-a.example/${hash}`);
  assert.equal(opened.ok, true);
  assert.deepEqual(opened.payload, payload);
  assert.equal(opened.fingerprint, fp);
  assert.equal(fp, await fingerprint(payload));
});

test("TEXT-02b a link cut short is refused and says how much arrived", async () => {
  const { hash, length } = await encodeHandoff(goodRequest());
  const cut = hash.slice(0, hash.length - Math.floor(length * 0.4));
  const result = await decodeHandoff(cut);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "truncated");
  assert.equal(result.expected, length);
  assert.ok(result.got < length && result.got > 0);
  assert.match(describeLinkFailure(result), /Only [\d,]+ of [\d,]+ characters arrived/);
});

test("TEXT-02c a changed character is refused", async () => {
  const { hash } = await encodeHandoff(goodRequest());
  const i = hash.length - 40;
  const swapped = hash.slice(0, i) + (hash[i] === "A" ? "B" : "A") + hash.slice(i + 1);
  const result = await decodeHandoff(swapped);
  assert.equal(result.ok, false);
  assert.ok(["corrupt", "fingerprint"].includes(result.reason));
});

test("TEXT-02d a link rebuilt with new text but the old fingerprint is refused", async () => {
  const a = await encodeHandoff(goodRequest({ text: "Original request text for the venue." }));
  const b = await encodeHandoff(goodRequest({ text: "Edited request text for the venue!!" }));
  const bodyB = b.hash.split(".")[3];
  const forged = `#h=v1.${b.length}.${a.fingerprint}.${bodyB}`;
  const result = await decodeHandoff(forged);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "fingerprint");
});

test("TEXT-02e punctuation after a pasted link does not break it, and a whole address works", async () => {
  const { hash } = await encodeHandoff(goodRequest());
  for (const tail of [".", ")", "!", ",", " thanks"]) {
    const r = await decodeHandoff(`see (https://desk-a.example/${hash}${tail}`);
    assert.equal(r.ok, true, `tail ${JSON.stringify(tail)}`);
  }
  assert.equal(extractFragment("nothing here"), null);
  assert.equal((await decodeHandoff("nothing here")).reason, "format");
  assert.equal((await decodeHandoff(`#h=v1.5.${"ab".repeat(32)}.xyz`)).reason, "truncated");
});

test("TEXT-02f the same handoff as a file opens, and a changed file does not", async () => {
  const payload = goodRequest();
  const file = await toHandoffFile(payload);
  const ok = await fromHandoffFile(file);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload, payload);
  const edited = file.replace("Pick a venue", "Pick a hotel");
  assert.equal((await fromHandoffFile(edited)).reason, "fingerprint");
  assert.equal((await fromHandoffFile("{nope")).reason, "corrupt");
  assert.equal((await fromHandoffFile("{}")).reason, "format");
});

test("TEXT-02g random payloads always open to themselves", async () => {
  const rnd = seeded(7);
  const words = ["venue", "deposit", "한국어", "quote", "🙂", "A&B", "line\nbreak", "\"quoted\"", "tab\there", "ß"];
  for (let n = 0; n < 60; n++) {
    const text = Array.from({ length: 1 + Math.floor(rnd() * 400) }, () => words[Math.floor(rnd() * words.length)]).join(" ");
    const payload = goodRequest({ id: `r_${n}`, text });
    const { hash } = await encodeHandoff(payload);
    const r = await decodeHandoff(hash);
    assert.equal(r.ok, true);
    assert.deepEqual(r.payload, payload);
  }
});

// ---- 12/15 session 7: a link or a file keeps to a size when it is opened (judge 6 gaps) ----------------------

const rawDeflate = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
const b64url = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""); };

test("LINK-03a a small link that unpacks into something huge is refused before it is unpacked in full", async () => {
  const body = b64url(await rawDeflate(new Uint8Array(40 * 1024 * 1024).fill(32)));
  assert.ok(body.length < 100000, `the test link is small: ${body.length}`);
  const t0 = Date.now();
  const r = await decodeHandoff(`#h=v1.${body.length}.${"0".repeat(64)}.${body}`);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "too_big");
  assert.ok(Date.now() - t0 < 3000, "it unpacked the whole thing first");
  assert.match(describeLinkFailure(r), /too big/i);
});

test("LINK-03b a link whose body is longer than any request could be is refused before it is read", async () => {
  const claimed = 5_000_000;
  const r = await decodeHandoff(`#h=v1.${claimed}.${"0".repeat(64)}.${"A".repeat(claimed)}`);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "too_big");
});

test("LINK-03c a saved file bigger than any handoff could be is refused before it is parsed", async () => {
  const big = JSON.stringify({ format: "handoff-desk/v1", fingerprint: "0".repeat(64), payload: { pad: "z".repeat(3_000_000) } });
  const r = await fromHandoffFile(big);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "too_big");
  // A full-size request still opens as a link and as a file.
  const full = goodRequest({ text: "a".repeat(20000), attachments: Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, mime: "text/plain", text: "b".repeat(20000) })) });
  const { hash } = await encodeHandoff(full);
  assert.equal((await decodeHandoff(hash)).ok, true);
  assert.equal((await fromHandoffFile(await toHandoffFile(full))).ok, true);
});
