// What this desk shares with other agent sites, through its action bridge. A caller loads
// bridge/action-bridge.html in a hidden frame on this origin, and its agents may use the actions
// registered here. The frame has no page, no desk and no log: it cannot see what the owner has
// received or decided, and it holds no key.
//
// prepare_handoff is a pure check. The caller's desk keeps the request it wrote as private
// context (sly_data), and this action reads it from there, so no model copies the text and no
// part of it can be cut short on the way. It answers with the gaps, or with a request that is
// ready for its sender's approval. It never makes a link a model can read.
import { OWNER, REVIEW } from "../js/config.js";
import { prepareHandoff, reviewSentence } from "../core/handoff.mjs";
import { reviewFor } from "../core/review.mjs";

class BridgeActions {
  static INTAKE = Object.freeze({
    owner: Object.freeze({ name: OWNER.name, id: OWNER.id, origin: OWNER.origin }),
    review: REVIEW,
    require: Object.freeze(["done_when"]),
  });

  static registerActions(actions) {
    actions.register(BridgeActions.intakeRules());
    actions.register(BridgeActions.prepareHandoff());
  }

  static intakeRules() {
    return {
      name: "intake_rules",
      description: `Read what ${OWNER.name} accepts and when ${OWNER.name} looks at requests. Facts only, the same for every caller. Call it to answer what can be sent here or when an answer can be expected. Changes nothing.`,
      effect: "read",
      availability: "bridge",
      callerOrigins: ["*"],
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const when = reviewFor(new Date(), REVIEW);
        return {
          owner: OWNER.name,
          desk_page: `${OWNER.origin}/`,
          accepts: "One request in one shape: a title, the request text, a decision card (the situation, two to four choices with what each changes, a recommendation with its reason, when an answer is needed, and what stops if it is late), and the material to read.",
          also_needed: ["done_when: when the asker can call it answered"],
          refused: "Requests that hold phone numbers, e-mail or street addresses, card or ID numbers, or other personal details.",
          reviews: reviewSentence(OWNER.name, REVIEW, when),
          promise: "A request is received for review. Nothing is done until the owner has looked at it and decided.",
        };
      },
    };
  }

  static prepareHandoff() {
    return {
      name: "prepare_handoff",
      description: `Check the sender's prepared request against ${OWNER.name}'s intake rules and prepare it for the sender's approval. The request is private context that this tool reads itself: you never write or copy it. If something is missing, the result says what, and you tell the caller in your own words without filling it in. If the result says the due time is before the next review, tell the caller and call again with due_choice flag only when they agree to keep it. Nothing is delivered to ${OWNER.name} by this: the sender approves and delivers the link themselves.`,
      effect: "read",
      availability: "bridge",
      callerOrigins: ["*"],
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: { due_choice: { type: "string", enum: ["flag"], description: "Only after the caller agreed to keep a due time that is before the next review: flag marks it as due before review." } },
      },
      slyData: { reads: ["outgoing"], writes: ["handoff"] },
      execute: async (args, context) => {
        const outgoing = context?.slyData?.outgoing;
        if (!outgoing || typeof outgoing !== "object") {
          return { ok: false, reason: "no_request", ask: `The caller has no request prepared. Ask the sender to describe the request on their own desk, then call again.` };
        }
        const result = await prepareHandoff({ ...outgoing, due_choice: args?.due_choice }, BridgeActions.INTAKE, { now: new Date() });
        if (!result.ok) return result;
        return { ...result.receipt, sly_data: { handoff: { payload: result.payload, hash: result.hash } } };
      },
    };
  }
}

export const registerActions = BridgeActions.registerActions;
