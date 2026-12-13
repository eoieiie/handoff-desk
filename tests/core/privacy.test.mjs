import test from "node:test";
import assert from "node:assert/strict";
import { scan, redact, describeFindings } from "../../src/core/privacy.mjs";

const kinds = (text, opts) => scan(text, opts).map((f) => f.kind);

test("PRIV-03a contact details, IDs, cards, accounts and keys are marked", () => {
  assert.deepEqual(kinds("write to ada.lee@example.com today"), ["email"]);
  assert.deepEqual(kinds("call +1 415 555 0132 tonight"), ["phone"]);
  assert.deepEqual(kinds("call 010-1234-5678"), ["phone"]);
  assert.deepEqual(kinds("call (415) 555-0132"), ["phone"]);
  assert.deepEqual(kinds("card 4242 4242 4242 4242 expires soon"), ["card"]);
  assert.deepEqual(kinds("ssn 123-45-6789"), ["id"]);
  assert.deepEqual(kinds("rrn 900101-1234567"), ["id"]);
  assert.deepEqual(kinds("pay to GB82 WEST 1234 5698 7654 32"), ["account"]);
  assert.deepEqual(kinds("key sk-or-v1-abcdefghijklmnopqrstuvwxyz0123456789"), ["key"]);
  assert.deepEqual(kinds("token: ghp_abcdefghijklmnopqrstuvwxyz0123456789"), ["key"]);
  assert.deepEqual(kinds("password = hunter2hunter2"), ["key"]);
});

test("PRIV-03b ordinary numbers are not marked", () => {
  const fine = [
    "Due 2027-01-12 at 17:00", "Order ORD-12345678 shipped", "Total $1,234,567.89 for the hall", "Version 12.4.1234.5",
    "Server at 192.168.100.200", "Room 4242 on floor 12", "Page 123 of 4567", "Call us in 2 or 3 days", "Meeting 10:30-11:45",
    "The year 2027 and 2028", "Invoice 000123456", "Quote #20260105 attached", "Capacity 40 and 400 deposit", "Phone numbers are private",
  ];
  for (const text of fine) assert.deepEqual(scan(text), [], text);
});

test("PRIV-03c words the owner marked are found as whole words only", () => {
  assert.deepEqual(kinds("Ada is at the clinic on Friday", { privateWords: ["clinic"] }), ["word"]);
  assert.deepEqual(kinds("Kimball and Kim", { privateWords: ["Kim"] }), ["word"]);
  assert.equal(scan("Kimball only", { privateWords: ["Kim"] }).length, 0);
  assert.deepEqual(kinds("병원에 다녀옵니다", { privateWords: ["병원"] }), ["word"]);
  assert.equal(scan("anything", { privateWords: ["", " ", "a"] }).length, 0);
});

test("PRIV-03d findings do not overlap and come in order; redact and describe never show the text", () => {
  const text = "mail a@b.co and call +1 415 555 0132; key sk-abcdefghijklmnopqrstuvwxyz";
  const found = scan(text);
  for (let i = 1; i < found.length; i++) assert.ok(found[i].start >= found[i - 1].end);
  const redacted = redact(text, found);
  assert.ok(!/a@b\.co|555 0132|sk-abc/.test(redacted));
  assert.ok(describeFindings(found).every((f) => !("text" in f)));
});
