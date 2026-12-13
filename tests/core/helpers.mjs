// Shared builders for the core tests. Names and numbers are made up.
export const goodCard = (over = {}) => ({
  situation: "Ben asks which venue to book for the March offsite.",
  options: [
    { id: "a", title: "Harbor Hall", changes: "Books the hall today; the deposit of 400 is paid on Friday." },
    { id: "b", title: "Loft Studio", changes: "Waits for the loft's quote; the date may move one week." },
  ],
  recommendation: { option: "a", why: "It is the only one with the whole team's date free." },
  due: "2027-01-08T17:00:00Z",
  if_late: "The hall is released to the next group.",
  ...over,
});

export const goodRequest = (over = {}) => ({
  v: 1,
  type: "request",
  id: "r_0001",
  created: "2027-01-05T09:00:00Z",
  from: { name: "Ben", desk: "https://desk-b.example" },
  to: { name: "Ada", desk: "https://desk-a.example" },
  title: "Pick a venue for the March offsite",
  text: "Please compare Harbor Hall and Loft Studio. The hall quote says: \"Deposit of 400 due on booking, refundable until 14 February.\" Tell me which to book.",
  fields: { deliverable: "A recommendation with the deposit terms", done_when: "Ben can book one venue", due: "2027-01-08T17:00:00Z", if_late: "The hall is released to the next group." },
  card: goodCard(),
  attachments: [{ name: "hall-quote.txt", mime: "text/plain", text: "Harbor Hall quote. Deposit of 400 due on booking, refundable until 14 February. Capacity 40." }],
  ...over,
});

export const seeded = (seed = 1) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

import { MemoryStore } from "../../src/core/store.mjs";
import { Desk } from "../../src/core/desk.mjs";

export const ADA = { name: "Ada", id: "desk_ada", origin: "https://desk-a.example", tz: "Asia/Seoul" };
export const BEN = { name: "Ben", id: "desk_ben", origin: "https://desk-b.example", tz: "Asia/Seoul" };
export const human = (name) => ({ kind: "human", name });
export const agent = (name) => ({ kind: "agent", name });

export const intakeFor = (owner = ADA) => ({ owner: { name: owner.name, id: owner.id, origin: owner.origin }, review: { time: "21:00", cutoff: "20:30", minutes: 15, tz: "Asia/Seoul" }, require: ["done_when"] });

/** What Ben's agent gives the intake agent's tool. */
export const intakeArgs = (over = {}) => {
  const r = goodRequest();
  return { from_name: "Ben", from_desk_id: "desk_ben", from_desk: BEN.origin, title: r.title, text: r.text, done_when: r.fields.done_when, deliverable: r.fields.deliverable, card: r.card, attachments: r.attachments, ...over };
};

export async function world({ start = "2027-01-05T03:00:00Z", seed = 3 } = {}) {
  const clock = { t: new Date(start).getTime() };
  const now = () => new Date(clock.t);
  const rng = seeded(seed);
  const ada = await new Desk({ store: new MemoryStore(), owner: ADA, now, rng }).init();
  const ben = await new Desk({ store: new MemoryStore(), owner: BEN, now, rng }).init();
  return { ada, ben, now, advance: (ms) => { clock.t += ms; }, rng };
}
