Official build and check scripts, unchanged, from the Open Agentic Web reference repository
(agentic-web, commit c664b0f, 2026-12-12): skills/agentify-website/scripts/. The scripts read
`../templates/`, so the matching templates are kept in `tools/templates/` (same commit).
`check_partner.mjs` also imports `../runtime/`; `tools/runtime/` forwards those imports to the
runtime of this repository.
