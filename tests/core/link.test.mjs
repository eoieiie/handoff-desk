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
  const [, , , bodyB] = b.hash.slice(3).split(/\.(?=[^.]*$)/)[0].split(".").length ? [0, 0, 0, b.hash.slice(b.hash.indexOf(".", b.hash.indexOf(".") + 1) + 10)] : [];
  const forged = `#h=v1.${b.length}.${a.fingerprint.slice(0, 8)}.${bodyB}`;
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
  assert.equal((await decodeHandoff("#h=v1.5.abcd1234.xyz")).reason, "truncated");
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
