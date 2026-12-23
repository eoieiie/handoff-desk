# Handoff Desk

**Agents ask once. People decide once. Nothing leaves without a click.**

Live, no sign-up: [Ada's desk](https://handoff-desk-ada.vercel.app) and [Ben's desk](https://handoff-desk-ben.vercel.app)

Founders, managers and project leads who get requests from other people's AI assistants, or from their own, today have to write back to ask what a request is about, what the options are and when it is due. With Handoff Desk each person gets a desk, a static open agentic website with an assistant beside it, and a request with a gap is handed back to the asking assistant before it reaches them, so what arrives is one decision card that already says it: the situation, the choices and what each changes, the reason for the recommendation, and the deadline. They read it, tap a choice, and the reply that goes back carries only quotes the desk has checked against the request.

**The whole way, in one line:** ask, handed back if a part is missing, the assistant fills it in, you approve, the answer comes back with its quotes checked. Once a request waits in the sender's approval queue, the round trip is four taps and two link openings.

- **One card.** The situation in a sentence, two to four choices and what each changes, a recommendation with its reason, a deadline, and what stops if it is late.
- **Two desks, two origins.** Ada's desk and Ben's desk are built from one source and each publishes `agent-manifest.json` with two networks: `<owner>_desk` (assistant, worker, verifier) and `ask_<owner>` (the public intake other sites call).
- **Other sites can call the intake.** A site on the unmodified reference runtime calls `ask_ada`: it reads Ada's public files from its own origin, asks its visitor for consent, runs the intake in its own page and gets Ada's answer from her bridge. `tests/e2e/outside_caller.e2e.mjs` runs that with one of the reference repository's example sites, and the reference `check_partner.mjs` passes for both desks (the commands are under [Tests](#tests)).
- **Code at the gate.** Fingerprints, card shape, quotes found in the source text (the listed ones and any words a reply's own sentence puts in quotation marks, on the desk that sends it and on the desk that receives it), personal details (in the sentence and in the quotes that go back with it), assistants talking to themselves, claims that work is finished, and the approval itself are plain code. No model decides what may leave.
- **The door runs the same rules.** The desk that receives a request applies the intake's card, size and personal-details rules again before it saves a line (`checkReceivedRequest`, rules HAND-07 and PRIV-03g), and the personal-details check reads every part that travels, names and file types included, so a link made by hand gets no shortcut.
- **The reply is read before the choice.** The draft reply and its quotes sit above the choice buttons, and the buttons say what they do ("Choose A · Harbor Hall"). When a quote is not in the request, the card shows the quote and the closest line of the request side by side, the buttons wait, and one tap puts the request's own line in its place. Dropping the quote, editing the text or removing the draft wait under "Other ways forward".

## Try it in five minutes

Open the two live desks above, or run both on your machine (Node 22 or newer, no install step):

```sh
npm run build                      # writes dist/ada and dist/ben
node tools/serve_pair.mjs dist     # Ada: http://127.0.0.1:4731  Ben: http://localhost:4732
```

Open both addresses in one browser. The servers stop with Ctrl+C, or by themselves after 20 minutes (`--minutes 60` for longer). If one of the ports is taken, build for two others and pass them along:

```sh
npm run build -- --ada-origin http://127.0.0.1:4741 --ben-origin http://localhost:4742
node tools/serve_pair.mjs dist --ada 4741 --ben 4742
```

**Without a model key**

1. On Ada's desk choose **Try an example request** and pick a choice with the buttons under the options. The reply is ready, and the desk hands out its link only after you choose.
2. Choose **Write a request**, **Fill in an example**, **Prepare without the assistant**, read it, and approve it. Copy the link.
3. On Ben's desk choose **Open a link**, paste it, decide, and copy the reply link. Open that on Ada's desk: the request is answered.
4. Try **I can't decide yet** on a card, cut a link in half and open it, or open **Activity** to see the log check itself.

**With the assistant.** Open the model settings in the right panel and connect OpenRouter, or paste a key for any OpenAI-compatible provider. The key stays in the browser tab and goes only to the provider. Then, on Ada's desk, write a request as above and say: *Prepare the request I wrote for Ben's desk and put it in my approval queue.* A consent card names Ben's origin before anything is sent to it.

## What the assistants do, and what only a person does

| An assistant can | Only the person can |
|---|---|
| list and read requests and see the review plan (`list_requests`, `read_request`, `review_plan`) | accept, decline or decide a card |
| write a draft with quotes and run the code checks on it (`save_draft`, `check_draft`) | approve a reply or a request; the desk hands out the link only then |
| record what a second assistant found when it compared the draft with what the request asked (`save_check`) | copy the link or save the file |
| remake a card the reader called unclear, from the part that was missing (`update_view`) | add files to the request being written |
| write the request for another desk and put it in the approval queue (`update_outgoing`, `stage_request`) | |

An assistant's tools are read tools and tools that prepare. The test `GATE-02` checks that no action of either desk can accept, approve, decline, send or release.

## How it uses the Open Agentic Web specification

| Spec | Where |
|---|---|
| Published networks (data only), manifest, links | `tools/site_networks.mjs`, `tools/build_sites.mjs` build them with the official `build_network.mjs` |
| `website_*` actions with declared effects | `site/site-actions.js` (the page's own desk), `site/bridge/bridge-actions.js` (the public intake) |
| Calling another site's network, consent card | `<owner>_desk` lists `ask_<peer>` by address; the runtime asks the person before it contacts the peer |
| Private context (`sly_data`, named fields only) | the request's words go from the page to the peer's intake action and back, never through a model |
| Bring your own key | the runtime's settings panel; `tests/e2e/two_desks.e2e.mjs` checks where the key goes |
| Static rules | `node tools/oaw-static.mjs dist/ada` runs the specification's static rules on a built site |

## Layout

```
src/core/     desk, checks, handoff, link, ledger, review, card: plain JavaScript, no model
site/         the desk's page, its actions and the public intake bridge
runtime/      the reference browser runtime with three small fixes (runtime/README.md)
tools/        build, static checker, local server for the two desks
tests/        rule-numbered tests (core, conformance, runtime) and a browser run (e2e)
```

## Tests

```sh
npm run check                     # 130 unit, conformance and runtime tests, no install step

npm install                       # once, for the browser run
npx playwright install chromium   # once: the browser it drives
npm run e2e                       # builds both desks, then runs 21 browser checks
```

One of the 21 opens an example site of the reference repository and calls Ada's intake from it. It looks for a clone next to this repository, or in the folder named in `AGENTIC_WEB_DIR`, and is skipped without one:

```sh
git clone https://github.com/cognizant-ai-labs/agentic-web ../agentic-web
```

The reference repository's own check of a site that others can call, with `node tools/serve_pair.mjs dist` running in another terminal:

```sh
node tools/official/check_partner.mjs http://127.0.0.1:4731/ask_ada    # OK: ... can be called from other sites.
node tools/official/check_partner.mjs http://localhost:4732/ask_ben
```

If ports 4731 to 4733 are taken, `bash tools/e2e_on_ports.sh 4751` runs the browser checks on three others.

Every test name starts with the rule it proves: `OAW-3.2-04` (a rule of the Open Agentic Web MVP specification, section 3.2), `GATE-02`, `EVID-01`, `SUB-02` (a submission requirement). `grep` a rule ID to find the rule, the test and the code. The browser run starts both desks on their own addresses, uses the real runtime and networks with a scripted model, and checks that a request travels out, is decided and comes back, that its words arrive unchanged and never reach a model, and that the key appears only in requests to the model provider.

## Publishing the two desks

```sh
node tools/build_sites.mjs --out dist --ada-origin https://ada.example --ben-origin https://ben.example
```

Each folder in `dist/` is a complete static site. Its `vercel.json` carries the response headers a published site needs: cross-origin reads of the public files, and a locked-down worker.

## Built with AI

An AI coding assistant wrote most of the code and tests from the author's design and rules. The author set the direction and decides what is published. Details: `docs/AI_USAGE.md`.

## License

Apache-2.0. The browser runtime in `runtime/` comes from cognizant-ai-labs/agentic-web (Apache-2.0); see `runtime/SOURCE.md`.
