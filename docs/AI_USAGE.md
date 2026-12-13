# AI use

Handoff Desk was built with an AI coding assistant (the Aside agent, on Anthropic Claude models).

| Who | What |
|---|---|
| The AI assistant | Read the Open Agentic Web specification and the reference runtime; wrote the rule table, the tests, the core modules, the pages, the build and check tools, the browser run and the documents; ran the tests and fixed what failed. |
| The author | Chose the competition and the kind of thing to build, set the rules it must keep, and reviews everything that is published: the sites, the repository, the video and this description. |

At run time the desk uses a model only through the visitor's own key (bring your own key, in the browser). Every check that decides what may leave is plain code, so the same input gives the same answer with any model, or with none.

The reference runtime in `runtime/` is the competition's Apache-2.0 code with three small changes, listed in `runtime/README.md`.
