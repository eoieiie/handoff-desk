import test from "node:test";
import assert from "node:assert/strict";
import { validateCard, describeGaps, cardMetrics, learnedRules } from "../../src/core/card.mjs";
import { goodCard } from "./helpers.mjs";

test("ASK-01a a full card passes, and each missing part is named", () => {
  assert.deepEqual(validateCard(goodCard()), { ok: true, missing: [], problems: [] });
  const gaps = (change) => validateCard(goodCard(change)).missing;
  assert.deepEqual(gaps({ situation: "" }), ["situation"]);
  assert.deepEqual(gaps({ options: [goodCard().options[0]] }), ["options"]);
  assert.deepEqual(gaps({ due: "" }), ["due"]);
  assert.deepEqual(gaps({ due: "next week" }), ["due"]);
  assert.deepEqual(gaps({ if_late: " " }), ["if_late"]);
  assert.deepEqual(gaps({ recommendation: { option: "a", why: "" } }), ["recommendation.why"]);
  assert.deepEqual(gaps({ options: [{ id: "a", title: "A", changes: "" }, goodCard().options[1]] }), ["options[0].changes"]);
  assert.equal(validateCard(null).ok, false);
  assert.match(describeGaps(validateCard(goodCard({ due: "", if_late: "" }))), /due, if_late/);
});

test("ASK-01b a card that is too long, points nowhere or repeats a choice is not passed on", () => {
  const long = "x".repeat(121);
  assert.equal(validateCard(goodCard({ situation: long })).ok, false);
  assert.equal(validateCard(goodCard({ recommendation: { option: "z", why: "because" } })).ok, false);
  const o = goodCard().options;
  assert.equal(validateCard(goodCard({ options: [o[0], { ...o[1], id: "a" }] })).ok, false);
  assert.equal(validateCard(goodCard({ options: [o[0], { ...o[1], title: o[0].title }] })).ok, false);
  assert.equal(validateCard(goodCard({ options: [...o, { id: "c", title: "C", changes: "c" }, { id: "d", title: "D", changes: "d" }, { id: "e", title: "E", changes: "e" }] })).ok, false);
});

test("ASK-03 one-go share, time to decide and asks again come from the log lines", () => {
  const e = (type, data) => ({ type, data });
  const log = [
    e("card_decided", { version: 1, elapsed_ms: 8000 }), e("card_decided", { version: 1, elapsed_ms: 20000 }),
    e("card_undecided", { tag: "missing_info" }), e("card_decided", { version: 2, elapsed_ms: 12000 }), e("card_decided", { version: 1, elapsed_ms: 4000 }), e("approved", {}),
  ];
  assert.deepEqual(cardMetrics(log), { decided: 4, one_go: 3, reasks: 1, median_seconds: 10 });
  assert.deepEqual(cardMetrics([]), { decided: 0, one_go: 0, reasks: 0, median_seconds: null });
});

test("ASK-05 the same tag twice for one agent adds a rule; once does not", () => {
  const rules = learnedRules([{ agent: "ask_ada", tag: "missing_info" }, { agent: "verifier", tag: "weak_reason" }, { agent: "ask_ada", tag: "missing_info" }]);
  assert.equal(rules.length, 1);
  assert.deepEqual([rules[0].agent, rules[0].tag], ["ask_ada", "missing_info"]);
  assert.match(rules[0].line, /already checked/);
});
