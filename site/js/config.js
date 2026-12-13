// Overwritten for each desk by tools/build_sites.mjs. These values are the defaults for tests.
export const OWNER = Object.freeze({ name: "Ada", id: "desk_ada", key: "ada", origin: "http://127.0.0.1:4731", tz: "Asia/Seoul" });
export const PEERS = Object.freeze([{ key: "ben", name: "Ben", id: "desk_ben", origin: "http://localhost:4732", network: "ask_ben", url: "http://localhost:4732/ask_ben" }]);
// The hours senders are told about. They are published with the site, so the sender's
// page and the bridge give the same answer (RVW-01).
export const REVIEW = Object.freeze({ time: "21:00", cutoff: "20:30", minutes: 15, tz: "Asia/Seoul" });
export const BUILD = Object.freeze({ commit: "dev", built_at: "1970-01-01T00:00:00Z" });
