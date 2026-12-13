import test from "node:test";
import assert from "node:assert/strict";
import { findInnerVoice, findCompletionClaims, receivedSentence } from "../../src/core/words.mjs";

test("META-01a thinking out loud and talk about the asker are found", () => {
  const bad = [
    "As an AI, I cannot book the venue.", "Let me think about the deposit terms.", "Thought: compare the two quotes first.",
    "The user wants a recommendation for the venue.", "I will now draft the reply.", "Sure! Here is the draft:", "Here's the summary of both quotes.",
    "I don't have access to the attachment.", "<think>compare</think> Harbor Hall is cheaper.", "TODO check the date", "Dear [Insert name],",
    "The requester asked for two options.", "Based on the above information, book the hall.", "I'm a language model and cannot sign.",
  ];
  for (const text of bad) assert.ok(findInnerVoice(text).length > 0, text);
});

test("META-01b a plain reply is not flagged", () => {
  const good = [
    "Book Harbor Hall. The quote says the deposit of 400 is refundable until 14 February.",
    "The user story in the attachment is clear, and the hall fits 40 people.",
    "I checked both quotes. The loft needs a week more to reply.",
    "Option A is cheaper by 120 and keeps the date.",
    "Plan B: wait one week for the loft's quote.",
    "The owner of the hall confirmed the date by phone on Monday.",
    "Thanks for sending the quotes. Both are comparable.",
    "Here are the numbers you asked for: 400 and 520.",
    "Todo lists are not needed for this request.",
    "Please check the attached floor plan.",
  ];
  for (const text of good) assert.deepEqual(findInnerVoice(text), [], text);
});

test("CLAIM-01a a claim of finished work is found while the item is not done", () => {
  const claims = [
    "I have sent the deposit.", "I've completed the booking.", "The reply has been submitted.", "All done!", "We just paid the invoice.",
    "The form was filed yesterday.", "Successfully sent to Ben.", "The deposit was paid.",
  ];
  for (const text of claims) assert.ok(findCompletionClaims(text, { status: "accepted" }).length > 0, text);
  assert.deepEqual(findCompletionClaims("I have sent the deposit.", { status: "done" }), []);
});

test("CLAIM-01b plans, conditions and the allowed wording are not claims", () => {
  const fine = [
    receivedSentence("Ada"), "The deposit has not been paid yet.", "I haven't sent anything.", "Once the reply is approved, it will be sent.",
    "If the form is submitted by Friday, the date holds.", "Not done yet: waiting for the quote.", "Until it is signed, nothing is booked.",
    "The hall needs to be booked by Friday.", "Ben will send the deposit next week.", "Whether the deposit was paid is unknown.",
  ];
  for (const text of fine) assert.deepEqual(findCompletionClaims(text, { status: "accepted" }), [], text);
});
