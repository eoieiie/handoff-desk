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
    "12 Harbor Court, Boston", "Bring it to 5 Market Way before noon", "9 Sutton Place", "10 Trafalgar Square London", "1 Infinite Parkway.",
    "한양대학로 55", "주소는 한양대학로 55입니다", "내일 한양대학로 55에서 만나요.", "테헤란로 152로 와 주세요", "충장로 12-3.", "서울 중구 을지로 30", "경기도 양평군 양서면 북한강로 89",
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
    "총으로 55명", "총으로 55", "a one way 2 day trip", "A One Way 2 day trip", "3 Supreme Court rulings", "2 Food Court tables", "1 Easy Way to save", "2 First Place ribbons",
    "Day 2 Centre Court, 3 pm", "Harbor Court 4 is free", "On 12 March Harbor Court opens", "In 2026 Union Square reopens", "At 5 Union Square will close", "2 Milky Way posters",
    "반드시 별도로 2", "서울 별도로 2", "순서대로 3, 예정대로 55", "회의로 55", "이동경로 3", "등산로 2", "산책로 3 곳", "중앙로 3개 차로", "중앙로 2027 계획", "가는 길 2", "둘레길 3코스", "서울로 3", "아폴로 11",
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
