import test from "node:test";
import assert from "node:assert/strict";
import { prepareHandoff } from "../../src/core/handoff.mjs";
import { decodeHandoff } from "../../src/core/link.mjs";
import { ADA, intakeFor, intakeArgs, goodCard, seeded } from "./helpers.mjs";

const env = (iso = "2027-01-05T03:00:00Z") => ({ now: new Date(iso), rng: seeded(5) });

test("ASK-04a the intake passes on only a full card and names what is missing", async () => {
  const ok = await prepareHandoff(intakeArgs(), intakeFor(), env());
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.to.desk_id, ADA.id);
  assert.equal((await decodeHandoff(ok.link)).ok, true);
  assert.match(ok.receipt.note, /^Received for Ada's review\. Not done yet\.$/);
  const bad = await prepareHandoff(intakeArgs({ card: goodCard({ if_late: "", due: "" }), done_when: "" }), intakeFor(), env());
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "incomplete");
  assert.deepEqual(bad.missing.sort(), ["card.due", "card.if_late", "done_when"]);
  assert.equal("link" in bad, false);
  const none = await prepareHandoff({}, intakeFor(), env());
  assert.equal(none.ok, false);
  assert.ok(none.missing.includes("from_name") && none.missing.includes("card.options"));
});

test("PRIV-03e the intake refuses a request with personal details and never repeats them", async () => {
  const r = await prepareHandoff(intakeArgs({ text: "Please call me on +1 415 555 0132 or write ada.lee@example.com about the hall." }), intakeFor(), env());
  assert.equal(r.ok, false);
  assert.equal(r.reason, "private");
  assert.deepEqual(r.findings.map((f) => f.kind).sort(), ["email", "phone"]);
  assert.ok(!JSON.stringify(r).includes("415") && !JSON.stringify(r).includes("example.com"));
  const inAttachment = await prepareHandoff(intakeArgs({ attachments: [{ name: "n.txt", text: "card 4242 4242 4242 4242" }] }), intakeFor(), env());
  assert.equal(inAttachment.reason, "private");
  // The public intake says it refuses street addresses (site/bridge/bridge-actions.js, intake_rules).
  const street = await prepareHandoff(intakeArgs({ text: "Please send the keys to 12 Elm Street before the visit." }), intakeFor(), env());
  assert.equal(street.reason, "private");
  assert.deepEqual(street.findings.map((f) => f.kind), ["street"]);
  assert.ok(!JSON.stringify(street).includes("Elm"));
});

test("RVW-01c a request sent after the cutoff is answered with tomorrow's review; before it, tonight's", async () => {
  const tomorrow = await prepareHandoff(intakeArgs(), intakeFor(), env("2027-01-05T11:40:00Z"));
  assert.equal(tomorrow.receipt.review.tomorrow, true);
  assert.match(tomorrow.receipt.review.text, /Ada reviews once a day at 21:00 \(Asia\/Seoul\)\. Sent after 20:30, so it is in tomorrow's review\./);
  const tonight = await prepareHandoff(intakeArgs(), intakeFor(), env("2027-01-05T03:00:00Z"));
  assert.equal(tonight.receipt.review.tomorrow, false);
});

test("RVW-07b a due time before the owner's next review goes back to the caller to settle", async () => {
  const early = goodCard({ due: "2027-01-05T08:00:00Z" });
  const ask = await prepareHandoff(intakeArgs({ card: early }), intakeFor(), env());
  assert.equal(ask.ok, false);
  assert.equal(ask.reason, "due_before_review");
  assert.match(ask.ask, /due_choice "flag"/);
  const flagged = await prepareHandoff(intakeArgs({ card: early, due_choice: "flag" }), intakeFor(), env());
  assert.equal(flagged.ok, true);
  assert.equal(flagged.payload.fields.before_review, true);
  assert.equal(flagged.receipt.review.due_before_review, true);
  const moved = await prepareHandoff(intakeArgs({ card: goodCard({ due: "2027-01-06T05:00:00Z" }) }), intakeFor(), env());
  assert.equal(moved.ok, true);
  assert.equal(moved.payload.fields.before_review, false);
});

test("TEXT-01a the request text is carried whole, unchanged, however long", async () => {
  const text = ("Paragraph about the venue quote. ".repeat(27) + "\n").repeat(20);
  const r = await prepareHandoff(intakeArgs({ text }), intakeFor(), env());
  assert.equal(r.ok, true);
  assert.equal((await decodeHandoff(r.hash)).payload.text, text);
  const tooLong = await prepareHandoff(intakeArgs({ text: "x".repeat(20001) }), intakeFor(), env());
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.problems.join(" "), /text is longer/);
});

// PRIV-03f: the check reads every part that travels, not only the parts a person would call the body.
const MAIL = "ben.kim@example.com";
const cardWith = (patch) => ({ ...goodCard(), ...patch });
const optionsWith = (i, patch) => goodCard().options.map((o, k) => (k === i ? { ...o, ...patch } : o));
const PLACES = {
  title: () => ({ title: `Venue, ask ${MAIL}` }),
  text: () => ({ text: `Please write to ${MAIL}.` }),
  done_when: () => ({ done_when: `Done when ${MAIL} can book` }),
  deliverable: () => ({ deliverable: `Send it to ${MAIL}` }),
  from_name: () => ({ from_name: `Ben ${MAIL}` }),
  from_desk_id: () => ({ from_desk_id: MAIL }),
  attachment_name: () => ({ attachments: [{ name: `${MAIL}.txt`, text: "Capacity 40." }] }),
  attachment_text: () => ({ attachments: [{ name: "q.txt", text: `Contact ${MAIL}` }] }),
  card_situation: () => ({ card: cardWith({ situation: `Ben (${MAIL}) asks which venue to book.` }) }),
  card_if_late: () => ({ card: cardWith({ if_late: `Mail ${MAIL} if late.` }) }),
  card_why: () => ({ card: cardWith({ recommendation: { option: "a", why: `Ask ${MAIL}` } }) }),
  option_title: () => ({ card: cardWith({ options: optionsWith(1, { title: MAIL }) }) }),
  option_changes: () => ({ card: cardWith({ options: optionsWith(0, { changes: `Books it; ${MAIL} pays.` }) }) }),
};

test("PRIV-03f an email in any part that travels stops the intake, and the answer names no part's text", async () => {
  const clean = await prepareHandoff(intakeArgs(), intakeFor(), env());
  assert.equal(clean.ok, true);
  for (const [place, patch] of Object.entries(PLACES)) {
    const r = await prepareHandoff(intakeArgs(patch()), intakeFor(), env());
    assert.equal(r.ok, false, `${place} went through`);
    assert.equal(r.reason, "private", `${place}: ${r.reason}`);
    assert.ok(r.findings.some((f) => f.kind === "email"), place);
    assert.ok(!JSON.stringify(r).includes("example.com"), `${place} repeated the address`);
    assert.equal("link" in r, false, place);
  }
});

test("HAND-07b an attachment's type must be a file type, so it cannot carry a sentence", async () => {
  const odd = await prepareHandoff(intakeArgs({ attachments: [{ name: "q.txt", mime: "please wire the deposit now", text: "Capacity 40." }] }), intakeFor(), env());
  assert.equal(odd.ok, false);
  assert.match(odd.problems.join(" "), /type/);
  const plain = await prepareHandoff(intakeArgs({ attachments: [{ name: "q.txt", text: "Capacity 40." }] }), intakeFor(), env());
  assert.equal(plain.ok, true);
  assert.equal(plain.payload.attachments[0].mime, "text/plain");
});

test("ASK-04f a choice id is a short code, so it cannot carry a sentence", async () => {
  const bad = await prepareHandoff(intakeArgs({ card: cardWith({ options: optionsWith(0, { id: "Book it and wire the money today" }) }) }), intakeFor(), env());
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join(" "), /id/);
});
