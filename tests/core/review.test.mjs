import test from "node:test";
import assert from "node:assert/strict";
import { reviewFor, nextReview, planReview, estimateMinutes, calibrationFactor, dueBeforeReview, zonedToUtc } from "../../src/core/review.mjs";

const S = { time: "21:00", cutoff: "20:30", minutes: 15, tz: "Asia/Seoul" };
const at = (iso) => new Date(iso);
const card = (id, over = {}) => ({ id, sender: "Ben", material: id, due: null, received_at: "2027-01-05T03:00:00Z", minutes: 3, ...over });

test("RVW-01a a request sent before the cutoff is for tonight, after it for tomorrow (Asia/Seoul)", () => {
  assert.equal(reviewFor(at("2027-01-05T11:29:00Z"), S).at.toISOString(), "2027-01-05T12:00:00.000Z");
  assert.equal(reviewFor(at("2027-01-05T11:30:00Z"), S).tomorrow, false);
  assert.equal(reviewFor(at("2027-01-05T11:31:00Z"), S).tomorrow, true);
  assert.equal(reviewFor(at("2027-01-05T11:31:00Z"), S).at.toISOString(), "2027-01-06T12:00:00.000Z");
  assert.equal(nextReview(at("2027-01-05T12:05:00Z"), S).toISOString(), "2027-01-06T12:00:00.000Z");
});

test("RVW-01b the clock change in spring keeps the review at 21:00 local time", () => {
  const la = { ...S, tz: "America/Los_Angeles" };
  assert.equal(zonedToUtc({ y: 2027, m: 3, d: 13, h: 21, min: 0 }, "America/Los_Angeles").toISOString(), "2027-03-14T05:00:00.000Z");
  assert.equal(zonedToUtc({ y: 2027, m: 3, d: 14, h: 21, min: 0 }, "America/Los_Angeles").toISOString(), "2027-03-15T04:00:00.000Z");
  assert.equal(nextReview(at("2027-03-14T10:00:00Z"), la).toISOString(), "2027-03-15T04:00:00.000Z");
});

test("RVW-02 tonight holds no more minutes than the daily amount; a card due before the next review is kept and marked", () => {
  const cards = [card("a", { minutes: 6 }), card("b", { minutes: 6 }), card("c", { minutes: 6 }), card("d", { minutes: 6, due: "2027-01-05T14:00:00Z" })];
  const plan = planReview(cards, at("2027-01-05T05:00:00Z"), S);
  assert.deepEqual(plan.tonight.map((c) => c.id), ["d", "a"]);
  assert.deepEqual(plan.later.map((c) => c.id), ["b", "c"]);
  assert.ok(plan.minutes <= S.minutes);
  const urgent = planReview([card("p", { minutes: 14, due: "2027-01-05T13:00:00Z" }), card("q", { minutes: 14, due: "2027-01-05T13:30:00Z" }), card("r", { minutes: 14 })], at("2027-01-05T05:00:00Z"), S);
  assert.deepEqual(urgent.tonight.map((c) => c.id), ["p", "q"]);
  assert.deepEqual(urgent.over_budget, ["q"]);
  assert.deepEqual(urgent.later.map((c) => c.id), ["r"]);
});

test("RVW-03 the same cards give the same order, whatever order they arrive in", () => {
  const cards = [card("c", { due: "2027-01-05T15:00:00Z" }), card("a", { due: "2027-01-05T14:00:00Z" }), card("b", { due: "2027-01-05T14:00:00Z", received_at: "2027-01-05T02:00:00Z" }), card("d")];
  const first = planReview(cards, at("2027-01-05T05:00:00Z"), S).tonight.map((c) => c.id);
  assert.deepEqual(first, ["b", "a", "c", "d"]);
  for (const perm of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) assert.deepEqual(planReview(perm.map((i) => cards[i]), at("2027-01-05T05:00:00Z"), S).tonight.map((c) => c.id), first);
});

test("RVW-04 items from one sender about one material sit together", () => {
  const cards = [card("a", { material: "m1", due: "2027-01-05T14:00:00Z", minutes: 2 }), card("b", { sender: "Cho", material: "m2", due: "2027-01-05T14:10:00Z", minutes: 2 }), card("c", { material: "m1", due: "2027-01-05T14:20:00Z", minutes: 2 })];
  assert.deepEqual(planReview(cards, at("2027-01-05T05:00:00Z"), S).tonight.map((c) => c.id), ["a", "c", "b"]);
});

test("RVW-05 an estimate is rounded up to half minutes, and five measured reviews correct it", () => {
  assert.equal(estimateMinutes({ requestItems: 2, resultChars: 1200, flags: 1, attachments: 1 }), 4);
  assert.equal(estimateMinutes({}), 1);
  assert.equal(calibrationFactor([{ estimate: 2, measured: 4 }, { estimate: 2, measured: 4 }]), 1);
  const five = [2, 2, 2, 2, 2].map((m, i) => ({ estimate: m, measured: [3, 4, 5, 3, 6][i] }));
  assert.equal(calibrationFactor(five), 2);
  const plan = planReview([card("a", { minutes: 4 })], at("2027-01-05T05:00:00Z"), S, 2);
  assert.equal(plan.tonight[0].minutes, 8);
});

test("RVW-06 nothing is dropped or decided: tonight and later together hold every card", () => {
  const cards = Array.from({ length: 12 }, (_, i) => card(`c${i}`, { minutes: 4, received_at: i > 8 ? "2027-01-05T11:45:00Z" : "2027-01-05T03:00:00Z" }));
  const plan = planReview(cards, at("2027-01-05T05:00:00Z"), S);
  assert.equal(plan.tonight.length + plan.later.length, cards.length);
  assert.ok(plan.minutes <= S.minutes);
  assert.ok(plan.later.some((c) => c.reason === "arrived after the cutoff"));
});

test("RVW-07 a due time before the owner's next review is noticed", () => {
  assert.equal(dueBeforeReview("2027-01-05T10:00:00Z", "2027-01-05T03:00:00Z", S), true);
  assert.equal(dueBeforeReview("2027-01-05T13:00:00Z", "2027-01-05T03:00:00Z", S), false);
  assert.equal(dueBeforeReview(null, "2027-01-05T03:00:00Z", S), false);
  assert.equal(dueBeforeReview("2027-01-06T05:00:00Z", "2027-01-05T11:45:00Z", S), true);
});

test("RVW-08 a card that came after the cutoff but is due before the next review after tonight is read tonight, in its due order", () => {
  const now = at("2027-01-05T11:45:00Z"); // 20:45 in Seoul, 15 minutes before tonight's review
  const urgent = card("urgent", { received_at: "2027-01-05T11:40:00Z", due: "2027-01-05T13:00:00Z", minutes: 3 });
  const calm = card("calm", { received_at: "2027-01-05T11:41:00Z", due: "2027-01-07T03:00:00Z", minutes: 3 });
  const none = card("none", { received_at: "2027-01-05T11:42:00Z", minutes: 3 });
  const early = card("early", { received_at: "2027-01-05T03:00:00Z", due: "2027-01-05T14:00:00Z", minutes: 3 });
  const plan = planReview([calm, none, early, urgent], now, S);
  assert.deepEqual(plan.tonight.map((c) => c.id), ["urgent", "early"], "the urgent card that came late waited a day");
  assert.equal(plan.tonight[0].late_urgent, true);
  assert.equal(plan.tonight[1].late_urgent, undefined);
  assert.deepEqual(plan.later.map((c) => c.id).sort(), ["calm", "none"]);
  assert.ok(plan.later.every((c) => c.reason === "arrived after the cutoff"));
  assert.equal(plan.tonight.length + plan.later.length, 4);
});
