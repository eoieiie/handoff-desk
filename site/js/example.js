// An example request, so a desk can be tried without writing one. It is plainly marked as an
// example, and it takes the same road as a real request: the intake check, then the link, then the desk.
import { prepareHandoff } from "../core/handoff.mjs";

const QUOTE = `Harbor Hall quote
Capacity: 40 seated. Deposit of 400 EUR due on booking, refundable until 14 February.
Free dates: 14, 21 and 28 March. Access: step-free entrance on the harbour side.`;
const LOFT = `Loft Studio note
The owner will send a quote on Monday. Capacity: 30. Free dates: 21 and 28 March.
No deposit has been stated yet.`;

export function exampleFields(due) {
  return {
    title: "Example: pick a venue for the March offsite",
    text: "We need one venue for the March offsite. The hall's quote is attached and the loft has not quoted yet. Which one should we book? The answer is needed to confirm the date with the team.",
    done_when: "We can book one venue",
    deliverable: "A choice with the reason",
    card: {
      situation: "We need to book a venue for the March offsite.",
      options: [
        { id: "a", title: "Harbor Hall", changes: "We book the hall now and pay the deposit of 400 EUR on Friday." },
        { id: "b", title: "Loft Studio", changes: "We wait for the loft's quote, and the date may move a week." },
      ],
      recommendation: { option: "a", why: "It is the only one with a stated deposit and refund date: 400 EUR, refundable until 14 February." },
      due,
      if_late: "The hall goes to the next group.",
    },
    attachments: [{ name: "hall-quote.txt", mime: "text/plain", text: QUOTE }, { name: "loft-note.txt", mime: "text/plain", text: LOFT }],
  };
}

/** Three days from now at 17:00 in the desk's time zone, as an ISO time. */
export function exampleDue(now, tz, fromLocal) {
  const d = new Date(now.getTime() + 3 * 86400000);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return fromLocal(`${p.year}-${p.month}-${p.day}T17:00`, tz);
}

/** An incoming example for this desk, from its paired desk, through the same intake as any request. */
export async function exampleIncoming({ owner, peer, review, now, tz, fromLocal, rng }) {
  const due = exampleDue(now, tz, fromLocal);
  const f = exampleFields(due);
  const intake = { owner: { name: owner.name, id: owner.id, origin: owner.origin }, review, require: ["done_when"] };
  return prepareHandoff({ from_name: peer.name, from_desk_id: peer.id, from_desk: peer.origin, ...f }, intake, { now, rng });
}
