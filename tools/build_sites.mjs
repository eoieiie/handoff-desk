#!/usr/bin/env node
// Builds the two desks into <out>/ada and <out>/ben: the page, the runtime, the core code, the
// agent networks, the manifest and the action bridge. The official build tool writes the network
// files and the discovery files and checks them, so a site that is published passes the same
// checks the challenge's own tool runs.
//
//   node tools/build_sites.mjs [--out dist] [--ada-origin URL] [--ben-origin URL] [--model NAME] [--only ada|ben] [--accent blue|orange]
import { cp, mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { askHocon, deskHocon, manifest, VERCEL, BRIDGE_TOOLS, ACCENTS, ACCENT } from "./site_networks.mjs";
import { OpenRouterConnect } from "../runtime/openrouter-connect.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

export const DEFAULTS = {
  out: path.join(ROOT, "dist"),
  origins: { ada: "http://127.0.0.1:4731", ben: "http://localhost:4732" },
  model: OpenRouterConnect.MODEL, // the panel sends only a model its provider lists
  review: { time: "21:00", cutoff: "20:30", minutes: 15, tz: "Asia/Seoul" },
};
const PEOPLE = { ada: { name: "Ada", id: "desk_ada" }, ben: { name: "Ben", id: "desk_ben" } };
const OTHER = { ada: "ben", ben: "ada" };

function official(args) {
  const run = spawnSync(process.execPath, [path.join(ROOT, "tools/official/build_network.mjs"), ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`official build failed (${args.join(" ")}):\n${run.stdout}\n${run.stderr}`.trim());
  return run.stdout;
}

export async function buildSite(key, { out = DEFAULTS.out, origins = DEFAULTS.origins, model = DEFAULTS.model, review = DEFAULTS.review, commit = "dev", builtAt = new Date().toISOString(), accent = ACCENT } = {}) {
  if (!ACCENTS[accent]) throw new Error(`--accent is one of ${Object.keys(ACCENTS).join(", ")}`);
  const me = PEOPLE[key];
  const otherKey = OTHER[key];
  const them = PEOPLE[otherKey];
  const dir = path.join(out, key);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });

  await cp(path.join(ROOT, "runtime"), path.join(dir, "runtime"), { recursive: true });
  await cp(path.join(ROOT, "src/core"), path.join(dir, "core"), { recursive: true });
  await cp(path.join(ROOT, "site"), dir, { recursive: true });

  const peer = { key: otherKey, name: them.name, id: them.id, origin: origins[otherKey], network: `ask_${otherKey}`, url: `${origins[otherKey]}/ask_${otherKey}` };
  const config = `// Written by tools/build_sites.mjs for ${me.name}'s desk.
export const OWNER = Object.freeze(${JSON.stringify({ name: me.name, id: me.id, key, origin: origins[key], tz: review.tz })});
export const PEERS = Object.freeze([${JSON.stringify(peer)}]);
export const REVIEW = Object.freeze(${JSON.stringify(review)});
export const BUILD = Object.freeze(${JSON.stringify({ commit, built_at: builtAt })});
`;
  await writeFile(path.join(dir, "js/config.js"), config);
  if (accent !== "blue") {
    const page = path.join(dir, "index.html");
    await writeFile(page, (await readFile(page, "utf8")).replace(/<html\b/, `<html data-accent="${accent}"`));
  }

  const m = manifest({ owner: me.name, key, peer, model, theme: ACCENTS[accent] });
  await writeFile(path.join(dir, `${key}_desk.hocon`), deskHocon({ owner: me.name, key, peer, model }));
  await writeFile(path.join(dir, `ask_${key}.hocon`), askHocon({ owner: me.name, key, model }));
  await writeFile(path.join(dir, "links.json"), JSON.stringify({ version: 1, networks: { [`${key}_desk`]: {}, [`ask_${key}`]: {} } }, null, 2));
  await writeFile(path.join(dir, "vercel.json"), JSON.stringify(VERCEL, null, 2));
  await writeFile(path.join(dir, "build.json"), JSON.stringify({ commit, built_at: builtAt, owner: key, origin: origins[key] }, null, 2));

  // The official tool checks networks[0] of the manifest it is given, so the intake network is built
  // from a copy of the manifest that lists it first. The owner's desk is built last, from the real one.
  // The official check wants each action in agentTools used by an agent of the network it builds, so that
  // pass lists only the actions the intake network uses. The published manifest lists them all.
  const askManifest = { ...m, networks: [m.networks[1], m.networks[0]], agent_mcp: { ...m.agent_mcp, network: `ask_${key}`, front_man: `ask_${key}` }, actions: { ...m.actions, agentTools: BRIDGE_TOOLS } };
  const askManifestFile = path.join(dir, "agent-manifest.ask.json");
  await writeFile(askManifestFile, JSON.stringify(askManifest, null, 2));
  const log = [];
  log.push(official([path.join(dir, `ask_${key}.hocon`), "--manifest", askManifestFile, "--runtime", path.join(dir, "runtime")]));
  await rm(askManifestFile);
  await writeFile(path.join(dir, "agent-manifest.json"), JSON.stringify(m, null, 2));
  log.push(official([path.join(dir, `${key}_desk.hocon`), "--manifest", path.join(dir, "agent-manifest.json"), "--runtime", path.join(dir, "runtime")]));
  return { dir, log: log.join("\n"), peer };
}

export async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.resolve(arg("out", DEFAULTS.out));
  const origins = { ada: arg("ada-origin", DEFAULTS.origins.ada), ben: arg("ben-origin", DEFAULTS.origins.ben) };
  const model = arg("model", DEFAULTS.model);
  const only = arg("only", null);
  const accent = arg("accent", ACCENT);
  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim() || "dev";
  for (const key of only ? [only] : ["ada", "ben"]) {
    const { dir, log } = await buildSite(key, { out, origins, model, commit, accent });
    console.log(`${key}: built ${dir}`);
    if (process.argv.includes("--verbose")) console.log(log);
  }
}
