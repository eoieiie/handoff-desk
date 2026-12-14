#!/bin/bash
# Build both desks for three ports in a row and run the browser checks on them.
# Use it when 4731 to 4733 are taken: a server left over from an earlier run answers on those ports
# with an older build, and the harness stops with a message instead of testing the wrong build.
#   bash tools/e2e_on_ports.sh [base port, default 4751] [dist folder, default tmp/dist_<base>]
set -eu
cd "$(dirname "$0")/.."
BASE="${1:-4751}"
OUT="${2:-tmp/dist_$BASE}"
node tools/build_sites.mjs --out "$OUT" --ada-origin "http://127.0.0.1:$BASE" --ben-origin "http://localhost:$((BASE + 1))"
E2E_PORT_BASE="$BASE" DESK_DIST="$OUT" node --test tests/e2e/two_desks.e2e.mjs tests/e2e/outside_caller.e2e.mjs
