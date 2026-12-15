// The strict success rule of a real-model trial: one recorded failure of any kind (second check missing,
// turn not ended, page error, gate leak, key leak) turns the trial into a failure.
export function strictOk(t) {
  return Boolean(t.ok) && (t.fail ?? []).length === 0 && !t.leaks;
}
