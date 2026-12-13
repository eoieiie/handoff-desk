import test from "node:test";
import assert from "node:assert/strict";
import { makeEntry, verifyChain, GENESIS } from "../../src/core/ledger.mjs";

const human = { kind: "human", name: "Ada" };
async function build(n) {
  const entries = [];
  for (let i = 0; i < n; i++) entries.push(await makeEntry(entries.at(-1) ?? null, { at: `2027-01-05T10:0${i}:00Z`, actor: human, type: "approved", item: `r_${i}`, data: { fp: `fp${i}` } }));
  return entries;
}

test("LEDG-01a a log built line by line checks out, and the first line points at the start", async () => {
  const log = await build(6);
  assert.equal(log[0].prev_hash, GENESIS);
  assert.deepEqual(await verifyChain(log), { ok: true });
  assert.deepEqual(await verifyChain([]), { ok: true });
});

test("LEDG-01b one changed detail, actor, time or hash is found at its line", async () => {
  for (const edit of [(e) => { e.data.fp = "other"; }, (e) => { e.actor.name = "Mallory"; }, (e) => { e.at = "2027-01-06T00:00:00Z"; }, (e) => { e.hash = "f".repeat(64); }, (e) => { e.type = "declined"; }]) {
    const log = structuredClone(await build(5));
    edit(log[2]);
    const r = await verifyChain(log);
    assert.equal(r.ok, false);
    assert.equal(r.seq, 3);
  }
});

test("LEDG-01c a line taken out, added in the middle or moved is found", async () => {
  const log = await build(5);
  assert.equal((await verifyChain([log[0], log[1], log[3], log[4]])).ok, false);
  assert.equal((await verifyChain([log[0], log[2], log[1], log[3], log[4]])).ok, false);
  assert.equal((await verifyChain(log.slice(1))).ok, false);
  const forged = await makeEntry(log[1], { at: "2027-01-05T10:09:00Z", actor: human, type: "approved", item: "x", data: {} });
  assert.equal((await verifyChain([log[0], log[1], forged, log[3]])).ok, false);
});
