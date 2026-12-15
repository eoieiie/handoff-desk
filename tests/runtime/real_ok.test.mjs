import test from "node:test";
import assert from "node:assert/strict";
import { strictOk } from "../e2e/real_ok.mjs";

test("REAL-OK-01 a trial with any recorded failure is not a success", () => {
  for (const f of ["turn_not_ended", "no_second_check", "pageerror", "gate_leak", "chat_line_missing"]) {
    assert.equal(strictOk({ ok: true, fail: [f], leaks: 0 }), false, f);
  }
});
test("REAL-OK-02 a key leak is a failure even with an empty fail list", () => {
  assert.equal(strictOk({ ok: true, fail: [], leaks: 1 }), false);
});
test("REAL-OK-03 a clean trial stays a success, a failed one stays failed", () => {
  assert.equal(strictOk({ ok: true, fail: [], leaks: 0 }), true);
  assert.equal(strictOk({ ok: false, fail: [], leaks: 0 }), false);
});
