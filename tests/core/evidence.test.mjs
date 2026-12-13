import test from "node:test";
import assert from "node:assert/strict";
import { buildSources, verifyEvidence } from "../../src/core/evidence.mjs";
import { goodRequest } from "./helpers.mjs";

const r = goodRequest();
const sources = buildSources({ request: r.text, attachments: r.attachments, references: [{ name: "style.md", text: "Always write dates as 14 February, never 14/02." }] });

test("EVID-02a a quote is accepted only when its words are in a source, character for character", () => {
  const out = verifyEvidence([
    { kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 due on booking" },
    { kind: "quote", source: "request", text: "Deposit of 400 due on booking,   refundable until 14 February." },
    { kind: "quote", text: "write dates as 14 February" },
    { kind: "quote", source: "request", text: "A deposit of 400 is due when you book" },
    { kind: "quote", source: "attachment:other.txt", text: "Deposit of 400 due on booking" },
    { kind: "quote", source: "request", text: "Capacity 40." },
  ], sources);
  assert.deepEqual(out.items.map((i) => i.ok), [true, true, true, false, false, false]);
  assert.equal(out.items[3].reason, "not_in_source");
  assert.equal(out.items[4].reason, "unknown_source");
  assert.equal(out.items[5].reason, "not_in_source");
  assert.equal(out.canComplete, false);
});

test("EVID-02b curly quotes, dashes and line breaks do not make a true quote fail", () => {
  const s = buildSources({ request: 'He said “book now” – then left.\nSecond  line.' });
  const out = verifyEvidence([{ kind: "quote", text: '"book now" - then left. Second line.' }], s);
  assert.equal(out.canComplete, true);
});

test("EVID-02c a link counts only when the address is in a source", () => {
  const s = buildSources({ request: "Terms are at https://hall.example/terms. Thanks." });
  const out = verifyEvidence([{ kind: "link", text: "https://hall.example/terms" }, { kind: "link", text: "https://evil.example/x" }], s);
  assert.deepEqual(out.items.map((i) => i.ok), [true, false]);
});

test("EVID-01 nothing can be completed without evidence, or with one bad item", () => {
  assert.equal(verifyEvidence([], sources).canComplete, false);
  assert.equal(verifyEvidence(undefined, sources).canComplete, false);
  assert.equal(verifyEvidence([{ kind: "quote", text: "Deposit of 400 due on booking" }], sources).canComplete, true);
  assert.equal(verifyEvidence([{ kind: "note", text: "trust me" }, { kind: "quote", text: "" }], sources).okCount, 0);
});

test("EVID-02f a quote that is not in the material comes with the closest line of the material, to read side by side", () => {
  const sources = buildSources({
    request: "We need a venue.\nThe hall asks a deposit of 400 on booking, refundable until 14 February.",
    attachments: [{ name: "loft.txt", text: "Loft quote pending. Capacity 30." }],
  });
  const out = verifyEvidence([
    { kind: "quote", source: "request", text: "The hall asks a deposit of 500 on booking, refundable until 14 March." },
    { kind: "quote", source: "request", text: "Parking is free for all guests on site." },
    { kind: "quote", source: "request", text: "The hall asks a deposit of 400 on booking" },
  ], sources);
  assert.deepEqual(out.items.map((i) => i.ok), [false, false, true]);
  assert.deepEqual(out.items[0].closest, { source: "request", label: "the request", line: "The hall asks a deposit of 400 on booking, refundable until 14 February." });
  assert.equal(out.items[1].closest, null);
  assert.equal("closest" in out.items[2], false);
});
