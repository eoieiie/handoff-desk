import test from "node:test";
import assert from "node:assert/strict";
import { runChecks, sourcesFor, summarizeChecks } from "../../src/core/checks.mjs";
import { quotedPassages, verifyEvidence } from "../../src/core/evidence.mjs";
import { goodRequest } from "./helpers.mjs";

const request = goodRequest();
const references = [{ name: "home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March. Write to hanna.berg@mail.example." }];
const sources = sourcesFor(request, references);
const trueQuote = { kind: "quote", source: "attachment:hall-quote.txt", text: "Deposit of 400 due on booking, refundable until 14 February." };
const run = (text, over = {}) => runChecks({ text, evidence: [trueQuote], sources, ...over });

test("EVID-02h the marks a reader takes for a quotation are found, and apostrophes, inch marks and unclosed marks are not", () => {
  const inner = (text) => quotedPassages(text).map((q) => q.inner);
  assert.deepEqual(inner('The hall says "Deposit of 400 due on booking" and nothing else.'), ["Deposit of 400 due on booking"]);
  assert.deepEqual(inner("It says \u201cDeposit of 400 due on booking\u201d."), ["Deposit of 400 due on booking"]);
  assert.deepEqual(inner("Es heißt \u201eAnzahlung von 400 bei Buchung\u201c."), ["Anzahlung von 400 bei Buchung"]);
  assert.deepEqual(inner("Il dit \u00abAcompte de 400 \u00e0 la r\u00e9servation\u00bb."), ["Acompte de 400 \u00e0 la r\u00e9servation"]);
  assert.deepEqual(inner("\u300c\u4e88\u7d04\u6642\u306b\u9810\u308a\u91d1400\u300d\u3068\u3042\u308a\u307e\u3059\u3002"), ["\u4e88\u7d04\u6642\u306b\u9810\u308a\u91d1400"]);
  assert.deepEqual(inner('"First passage here" and then "second passage here".'), ["First passage here", "second passage here"]);
  assert.deepEqual(inner("The hall's quote and the clients' deposit are fine, it's 5\" long."), []);
  assert.deepEqual(inner('He said "never closed and went on.'), []);
  assert.equal(quotedPassages('A "b c d" e')[0].raw, '"b c d"', "the raw passage keeps its marks, so it can be replaced in the text");
});

test("EVID-02h a made-up passage in the text locks the draft even when the listed quote is true", () => {
  const made = run('The hall wrote: "Full refund at any time, no questions asked, until the day of the event."');
  assert.equal(made.evidence.canComplete, true, "the listed quote is true");
  assert.equal(made.locked, true);
  assert.equal(made.ok, false);
  assert.equal(made.textQuotes.badCount, 1);
  assert.equal(made.textQuotes.items[0].reason, "not_in_source");
  assert.match(summarizeChecks(made), /a quote in the text is not in the request/);
  assert.ok(!/the quote is not in the request/.test(summarizeChecks(made).replace("a quote in the text is not in the request", "")), "the listed quote is not blamed");
  const two = run('"Full refund at any time, no questions asked" and "Free cancellation on the day itself" are both claims.');
  assert.equal(two.textQuotes.badCount, 2);
  assert.match(summarizeChecks(two), /2 quotes in the text are not in the request/);
});

test("EVID-02h a passage that is the request's own words passes, tidied the way listed quotes are", () => {
  assert.equal(run('The hall wrote: "Deposit of 400 due on booking, refundable until 14 February."').ok, true);
  const dashed = sourcesFor({ text: "The terms say: free changes until 14 February - then 400 is kept.  Capacity 40." });
  const dashedQuote = { kind: "quote", source: "request", text: "free changes until 14 February - then 400 is kept" };
  assert.equal(runChecks({ text: "It says \u201cfree changes until 14  February \u2013 then 400 is kept\u201d.", evidence: [dashedQuote], sources: dashed }).locked, false, "spaces, dashes and quote marks tidy the same on both sides");
  assert.equal(run('The hall wrote: "Deposit of 400 due on booking."').locked, false, "a full stop inside the closing mark is style");
  assert.equal(run('It says "Deposit of 400 due on booking ... refundable until 14 February".').locked, false, "pieces between ellipses are each in the text");
  assert.equal(run("It says \"Deposit of 400 due on booking [\u2026] refundable until 14 February\".").locked, false);
  assert.equal(run('It says "Deposit of 400 due on booking ... fully refundable at any time".').locked, true, "a piece that is not in the text stops it");
  assert.equal(run('Hall wrote "Harbor Hall quote. Deposit of 400 due on booking" and Capacity 40 follows.').locked, false, "from an attachment");
  assert.equal(run('Your own note says "Backup venue: Hanna Berg\'s flat at Elm Street 4".').locked, false, "from a reference");
});

test("EVID-02h labels and the request's title and card count as the request for words in the text, but not for listed quotes", () => {
  assert.equal(run('Choose "Harbor Hall", not "Loft Studio" and not "Option B".').locked, false, "short labels are not claims");
  assert.equal(run('You asked to "Pick a venue for the March offsite".').locked, false, "the title");
  assert.equal(run('Option B "Waits for the loft\'s quote; the date may move one week." is the slower one.').locked, false, "the card");
  assert.equal(run("If late, \u201cThe hall is released to the next group.\u201d").locked, false, "the card's late line");
  // The listed quote stays held to the request text and its attachments.
  const listed = verifyEvidence([{ kind: "quote", source: "request", text: "Waits for the loft's quote; the date may move one week." }], sources);
  assert.equal(listed.canComplete, false);
  assert.equal(listed.items[0].reason, "not_in_source");
  assert.equal(listed.items[0].closest, null, "a card line is never offered as the closest line of a listed quote");
});

test("EVID-02h no listed quote and no text quote stay as before: no evidence locks, and text without quotation marks is not read as a quote", () => {
  assert.equal(runChecks({ text: "Book the hall.", evidence: [], sources }).locked, true);
  assert.equal(runChecks({ text: "Book the hall. The hall wrote that the deposit is refundable until 14 February.", evidence: [trueQuote], sources }).ok, true);
  assert.equal(runChecks({ text: "", evidence: [], sources }).locked, false, "no text, nothing to stop");
  assert.deepEqual(run("").textQuotes, { items: [], okCount: 0, badCount: 0 });
});

test("PRIV-03i a personal word or detail inside a listed quote is a warning, with which quote it is in and never its text", () => {
  const note = { kind: "quote", source: "reference:home-notes.txt", text: "Backup venue: Hanna Berg's flat at Elm Street 4, free on 12 March." };
  const plain = runChecks({ text: "Harbor Hall fits.", evidence: [trueQuote, note], sources, privateWords: ["Hanna Berg"] });
  assert.equal(plain.privacy.length, 0, "the sentence holds nothing");
  assert.deepEqual(plain.quotePrivacy.map((f) => [f.kind, f.quote, f.part]), [["word", 1, "text"], ["street", 1, "text"]]);
  assert.ok(!JSON.stringify(plain.quotePrivacy).includes("Hanna"), "a finding never repeats the text");
  assert.equal(plain.warnings, 2);
  assert.equal(plain.locked, false, "a warning is not a hard stop");
  assert.equal(plain.ok, false);
  assert.match(summarizeChecks(plain), /2 personal details in a quote/);
  // Without the owner's word the name is fine; a street address and an email address are found without any word.
  const flat = { kind: "quote", source: "reference:home-notes.txt", text: "Backup venue: Hanna Berg's flat" };
  assert.equal(runChecks({ text: "Harbor Hall fits.", evidence: [trueQuote, flat], sources }).quotePrivacy.length, 0);
  assert.deepEqual(runChecks({ text: "Harbor Hall fits.", evidence: [trueQuote, note], sources }).quotePrivacy.map((f) => f.kind), ["street"]);
  const mail = { kind: "quote", source: "reference:home-notes.txt", text: "Write to hanna.berg@mail.example." };
  assert.deepEqual(runChecks({ text: "Harbor Hall fits.", evidence: [trueQuote, mail], sources }).quotePrivacy.map((f) => f.kind), ["email"]);
  // The name of the source travels with the quote too.
  const named = { kind: "quote", source: "reference:home-notes.txt", text: "Backup venue: free on 12 March." };
  const byName = runChecks({ text: "Harbor Hall fits.", evidence: [trueQuote, named], sources, privateWords: ["home-notes"] });
  assert.deepEqual(byName.quotePrivacy.map((f) => [f.kind, f.quote, f.part]), [["word", 1, "source"]]);
  // A quote that is not a list item, or a list with holes, never crashes a check.
  assert.equal(runChecks({ text: "x", evidence: [null, undefined, { kind: "quote" }], sources, privateWords: ["Hanna"] }).quotePrivacy.length, 0);
});
