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
  const streets = [
    "Meet at 12 Elm Street, Springfield", "Send it to 221B Baker St.", "1600 Pennsylvania Ave NW", "at 350 5th Avenue", "7 Old Mill Road",
    "Her flat at Elm Street 4, free on 12 March", "Abbey Road 3", "Hauptstraße 12, Berlin", "Berliner Straße 12a", "Hauptstr. 12", "12 rue de Rivoli, Paris",
    "서울 강남구 테헤란로 152 3층", "경기도 안산시 상록구 한양대학로 55", "테헤란로8길 12, 2층",
  ];
  for (const text of streets) assert.deepEqual(kinds(text), ["street"], text);
});

test("PRIV-03b ordinary numbers are not marked", () => {
  const fine = [
    "Due 2027-01-12 at 17:00", "Order ORD-12345678 shipped", "Total $1,234,567.89 for the hall", "Version 12.4.1234.5",
    "Server at 192.168.100.200", "Room 4242 on floor 12", "Page 123 of 4567", "Call us in 2 or 3 days", "Meeting 10:30-11:45",
    "The year 2027 and 2028", "Invoice 000123456", "Quote #20260105 attached", "Capacity 40 and 400 deposit", "Phone numbers are private",
    "Two halls on Elm Street", "Wall Street 2027 outlook", "Elm Street 4 March viewing", "17 March St Patrick's party", "The Road 2 is a film", "2 Google Drive links",
    "3 options\nMain Street hall", "Harbor Hall, 400 EUR, refund until 14 February", "추가로 3명, 별도로 2", "앞으로 3 일 안에", "다시 새로 3", "서울 강남구 회의실 2",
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
