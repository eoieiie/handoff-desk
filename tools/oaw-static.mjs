// Static checks of a published open agentic website folder.
//
// Each check is named by the rule it proves. Rule IDs follow the Open Agentic Web
// MVP specification (Profile 0.2 = 0.3): OAW-<section>-<n>. SUB-<n> are the
// challenge's submission requirements. The rule table lives in
// spec/규격_규칙표.md of the project folder.
//
// Usage: node tools/oaw-static.mjs <site folder>
// Exit code 1 when any rule fails.

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { parseHocon } from "../runtime/hocon.js";
import { find_front_man } from "../runtime/generated/graph.gen.mjs";

const OPTIONAL_PUBLIC_FILES = ["links.json", "agent-mcp.json", ".well-known/nsdeploy.json", ".well-known/nsdeploy-agent.json"];

async function readText(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function parseJson(text) {
  try {
    return { value: JSON.parse(text) };
  } catch (error) {
    return { error: error.message };
  }
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

// Reads everything the checks need. Missing or broken files are recorded, never thrown,
// so each rule can report its own failure.
export async function loadSite(dir) {
  const site = { dir, files: {}, networks: [] };
  const manifestText = await readText(path.join(dir, "agent-manifest.json"));
  site.files["agent-manifest.json"] = manifestText;
  const manifest = manifestText == null ? { error: "agent-manifest.json is missing" } : parseJson(manifestText);
  site.manifest = manifest.value ?? null;
  site.manifestError = manifest.error ?? null;

  for (const entry of Array.isArray(site.manifest?.networks) ? site.manifest.networks : []) {
    const rel = typeof entry?.hocon === "string" ? entry.hocon.replace(/^\.\//, "") : null;
    const text = rel ? await readText(path.join(dir, rel)) : null;
    if (rel) site.files[rel] = text;
    const parsed = text == null ? { error: `${rel ?? "(no hocon path)"} is missing` } : parseJson(text);
    const hoconRel = rel && rel.endsWith(".network.json") ? rel.replace(/\.network\.json$/, ".hocon") : null;
    const hoconText = hoconRel ? await readText(path.join(dir, hoconRel)) : null;
    site.networks.push({ entry, rel, text, json: parsed.value ?? null, parseError: parsed.error ?? null, hoconText });
  }

  for (const rel of OPTIONAL_PUBLIC_FILES) {
    const text = await readText(path.join(dir, rel));
    if (text != null) site.files[rel] = text;
  }
  const linksText = site.files["links.json"];
  const links = linksText == null ? { error: "links.json is missing" } : parseJson(linksText);
  site.links = links.value ?? null;
  site.linksError = links.error ?? null;

  const hostingText = await readText(path.join(dir, "vercel.json"));
  site.hosting = hostingText == null ? null : parseJson(hostingText).value ?? null;
  site.hasRuntime = (await exists(path.join(dir, "runtime", "index.js"))) && (await exists(path.join(dir, "runtime", "engine.js")));
  return site;
}

const ok = (detail = "") => ({ ok: true, detail });
const fail = (detail) => ({ ok: false, detail });
// The official build adds one reference, {"name": "website_x", "toolbox": "website_x"}, for each website
// action an agent lists. It points at an action the page registers, so it is data, not code.
const isWebsiteReference = (agent, site) =>
  Boolean(agent && agent.toolbox && agent.toolbox === agent.name && /^website_/.test(agent.name) && Object.keys(agent).length === 2
    && (site?.manifest?.actions?.agentTools ?? []).includes(agent.name.slice("website_".length)));
const allAgentsOf = (network) => (Array.isArray(network.json?.tools) ? network.json.tools : []);
const agentsOf = (network, site) => allAgentsOf(network).filter((agent) => !isWebsiteReference(agent, site));
const descriptionOf = (agent) => String(agent?.function?.description ?? agent?.description ?? "").trim();
const isCoded = (agent) => Boolean(agent?.class || agent?.toolbox);
const nonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;

// Headers a Vercel-style config sends for one path. Supports exact sources and "(.*)"
// wildcards, which is all this project's vercel.json uses.
export function headersFor(site, urlPath) {
  const out = {};
  for (const rule of Array.isArray(site.hosting?.headers) ? site.hosting.headers : []) {
    const pattern = String(rule?.source ?? "")
      .split("(.*)")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    if (new RegExp(`^${pattern}$`).test(urlPath)) {
      for (const header of Array.isArray(rule.headers) ? rule.headers : []) {
        out[String(header.key).toLowerCase()] = String(header.value);
      }
    }
  }
  return out;
}

const LOCAL_DEPENDENCIES = [
  ["an include directive", /"include"\s*:|(^|\s)include\s+(required\()?"/m],
  ["an environment substitution", /\$\{[^}]+\}/],
  ["a file: URL", /file:\/\//i],
  ["a local file path", /(^|["\s(])\/(Users|home|root)\/|[A-Za-z]:\\\\/m],
];

export const SECRET_PATTERNS = [
  ["an API key (sk-...)", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["an Otari key", /\botk_[A-Za-z0-9_]{16,}/],
  ["a GitHub token", /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ["an AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["a Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["an email address", /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/],
  ["a phone number", /\b01[016789]-?\d{3,4}-?\d{4}\b/],
  ["a resident registration number", /\b\d{6}-[1-4]\d{6}\b/],
];

function isAllowedRouter(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function checkSlyRule(value) {
  if (value === undefined) return null;
  if (Array.isArray(value)) {
    if (value.some((key) => typeof key !== "string" || key === "*")) return "lists \"*\" or a non-string";
    return null;
  }
  if (value && typeof value === "object") {
    if (Object.keys(value).includes("*")) return "uses \"*\" as a key";
    return null;
  }
  return `is ${JSON.stringify(value)}, not a list of named fields`;
}

export const RULES = {
  "OAW-2-01": {
    title: "network passes the runtime validator",
    check(site) {
      if (!site.networks.length) return fail("the manifest lists no network");
      const problems = [];
      for (const network of site.networks) {
        if (network.parseError) {
          problems.push(`${network.rel ?? network.entry?.name}: ${network.parseError}`);
          continue;
        }
        const { errors } = validateNetwork(new AgentNetwork(network.json, network.entry?.name));
        for (const error of errors) problems.push(`${network.entry?.name}: ${error}`);
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2-02": {
    title: "published JSON equals its HOCON source",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        if (network.hoconText == null || !network.json) continue;
        let parsed;
        try {
          parsed = parseHocon(network.hoconText);
        } catch (error) {
          problems.push(`${network.rel}: HOCON does not parse (${error.message})`);
          continue;
        }
        const published = { ...network.json, tools: agentsOf(network, site) };
        if (!isDeepStrictEqual(parsed, published)) problems.push(`${network.rel} differs from its .hocon source`);
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2-03": {
    title: "no include, substitution or local path in a published network",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        for (const [label, pattern] of LOCAL_DEPENDENCIES) {
          if (network.text != null && pattern.test(network.text)) problems.push(`${network.rel} has ${label}`);
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.1-01": {
    title: "each network has a name, a description and a front agent",
    check(site) {
      if (!site.networks.length) return fail("the manifest lists no network");
      const problems = [];
      for (const network of site.networks) {
        const { entry } = network;
        if (!nonEmptyString(entry?.name)) problems.push("a manifest entry has no name");
        if (!nonEmptyString(entry?.front_man)) problems.push(`${entry?.name}: no front_man`);
        if (!network.json) continue;
        if (!nonEmptyString(network.json.metadata?.description)) problems.push(`${entry?.name}: metadata.description is empty`);
        const front = find_front_man(network.json);
        if (front !== entry?.front_man) problems.push(`${entry?.name}: front_man is "${entry?.front_man}" but the network's front agent is "${front}"`);
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.1-02": {
    title: "agent names are unique and each agent has description, instructions and tools",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        const seen = new Set();
        for (const agent of agentsOf(network, site)) {
          const name = agent?.name;
          if (!nonEmptyString(name)) {
            problems.push(`${network.entry?.name}: an agent has no name`);
            continue;
          }
          if (seen.has(name)) problems.push(`${network.entry?.name}: agent name "${name}" is used twice`);
          seen.add(name);
          if (!descriptionOf(agent)) problems.push(`${name}: no function description`);
          if (!isCoded(agent) && !nonEmptyString(agent.instructions)) problems.push(`${name}: no instructions`);
          if (!Array.isArray(agent.tools)) problems.push(`${name}: "tools" is not a list`);
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.1-03": {
    title: "every callable agent has a JSON Schema input",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        for (const agent of agentsOf(network, site)) {
          const parameters = agent?.function?.parameters;
          const properties = parameters?.properties;
          if (parameters?.type !== "object" || !properties || typeof properties !== "object" || !Object.keys(properties).length) {
            problems.push(`${agent?.name}: function.parameters is not an object schema with properties`);
          }
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.1-04": {
    // The spec says structured outputs SHOULD declare schemas. The place for it in a network is the agent's
    // function, as sly_data_output_schema (the HOCON reference, section sly_data_output_schema): one entry per
    // sly_data field the agent lets out to its caller (allow.to_upstream.sly_data).
    title: "structured outputs that leave an agent declare a schema",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        for (const agent of agentsOf(network, site)) {
          const keys = agent?.allow?.to_upstream?.sly_data;
          if (!Array.isArray(keys)) continue; // OAW-2.1-06 refuses anything but a list of names
          const declared = agent?.function?.sly_data_output_schema?.properties;
          for (const key of keys) {
            const entry = declared && typeof declared === "object" ? declared[key] : null;
            if (!entry || typeof entry !== "object" || typeof entry.type !== "string") {
              problems.push(`${agent.name}: sly_data "${key}" goes back to the caller without function.sly_data_output_schema.properties.${key}.type`);
            }
          }
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.1-06": {
    title: "only named sly_data fields cross a site boundary",
    check(site) {
      const problems = [];
      for (const network of site.networks) {
        for (const agent of agentsOf(network, site)) {
          for (const direction of ["to_downstream", "from_downstream", "to_upstream"]) {
            const problem = checkSlyRule(agent?.allow?.[direction]?.sly_data);
            if (problem) problems.push(`${agent.name}: allow.${direction}.sly_data ${problem}`);
          }
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.2-01": {
    title: "the published network is data only",
    check(site) {
      const problems = [];
      if (site.manifest?.coded_tools) problems.push("the manifest publishes a coded-tool bundle");
      for (const network of site.networks) {
        for (const agent of agentsOf(network, site)) {
          for (const key of ["class", "toolbox", "command"]) {
            if (agent?.[key] !== undefined) problems.push(`${agent.name}: has "${key}"`);
          }
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-2.2-02": {
    title: "no secret, key, token or personal value in any published file",
    check(site) {
      const problems = [];
      for (const [rel, text] of Object.entries(site.files)) {
        if (text == null) continue;
        for (const [label, pattern] of SECRET_PATTERNS) {
          if (pattern.test(text)) problems.push(`${rel} has ${label}`);
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-3.2-10": {
    title: "every public agent file sends Access-Control-Allow-Origin",
    check(site) {
      if (!site.hosting) return fail("no vercel.json headers configuration");
      const paths = ["/agent-manifest.json", ...site.networks.filter((n) => n.rel).map((n) => `/${n.rel}`)];
      for (const rel of OPTIONAL_PUBLIC_FILES) if (site.files[rel] != null) paths.push(`/${rel}`);
      const missing = paths.filter((p) => headersFor(site, p)["access-control-allow-origin"] !== "*");
      return missing.length ? fail(`no Access-Control-Allow-Origin: * on ${missing.join(", ")}`) : ok();
    },
  },
  "OAW-3.2-11": {
    title: "no coded-tool bundle is published and the sandbox worker keeps its CSP",
    check(site) {
      const problems = [];
      if (site.manifest?.coded_tools) problems.push("the manifest publishes a coded-tool bundle");
      const csp = headersFor(site, "/runtime/sandbox-worker.js")["content-security-policy"] ?? "";
      if (!csp.includes("default-src 'none'")) problems.push("runtime/sandbox-worker.js has no default-src 'none' CSP");
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-3.3-01": {
    title: "the manifest lists name, front_man, hocon, llm_router and peer policy",
    check(site) {
      if (site.manifestError) return fail(site.manifestError);
      const m = site.manifest;
      const problems = [];
      if (!Array.isArray(m?.networks) || !m.networks.length) problems.push("networks is empty");
      for (const entry of Array.isArray(m?.networks) ? m.networks : []) {
        for (const key of ["name", "front_man", "hocon"]) {
          if (!nonEmptyString(entry?.[key])) problems.push(`a network entry has no ${key}`);
        }
      }
      if (!m?.llm_router || !nonEmptyString(m.llm_router.base_url)) problems.push("llm_router.base_url is missing");
      if (!m?.peer_policy || !nonEmptyString(m.peer_policy.mode)) problems.push("peer_policy.mode is missing");
      if (!Array.isArray(m?.allowed_peers)) problems.push("allowed_peers is not a list");
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-3.3-03": {
    title: "links.json is public and well formed",
    check(site) {
      if (site.linksError) return fail(site.linksError);
      const problems = [];
      const names = new Set(site.networks.map((n) => n.entry?.name));
      if (site.links?.version !== 1) problems.push("version is not 1");
      const networks = site.links?.networks;
      if (!networks || typeof networks !== "object" || Array.isArray(networks)) {
        problems.push("networks is not an object");
      } else {
        for (const [name, bindings] of Object.entries(networks)) {
          if (!names.has(name)) problems.push(`"${name}" is not a network in the manifest`);
          for (const [ref, url] of Object.entries(bindings ?? {})) {
            if (typeof url !== "string" || !/^https?:\/\//.test(url)) problems.push(`${name}.${ref} is not an http(s) URL`);
          }
        }
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "OAW-4-01": {
    title: "the site publishes a default router and model",
    check(site) {
      const problems = [];
      const base = site.manifest?.llm_router?.base_url;
      if (!nonEmptyString(base) || !isAllowedRouter(base)) problems.push(`llm_router.base_url "${base}" is not https (or loopback http)`);
      for (const network of site.networks) {
        if (!network.json) continue;
        const networkModel = network.json.llm_config?.model_name;
        const agentsWithout = agentsOf(network, site).filter((a) => !isCoded(a) && !nonEmptyString(a?.llm_config?.model_name));
        if (!nonEmptyString(networkModel) && agentsWithout.length) problems.push(`${network.entry?.name}: no llm_config.model_name`);
      }
      return problems.length ? fail(problems.join("; ")) : ok();
    },
  },
  "SUB-02": {
    title: "a public JSON file describes the agent network",
    check(site) {
      if (site.manifestError) return fail(site.manifestError);
      const parsed = site.networks.filter((n) => n.json && Array.isArray(n.json.tools));
      return parsed.length ? ok() : fail("no network JSON parses");
    },
  },
  "SUB-03": {
    title: "a runtime file runs the network in the browser",
    check(site) {
      return site.hasRuntime ? ok() : fail("runtime/index.js and runtime/engine.js are not both there");
    },
  },
};

export function checkRule(id, site) {
  const rule = RULES[id];
  if (!rule) throw new Error(`Unknown rule ${id}`);
  return { id, title: rule.title, ...rule.check(site) };
}

export function checkSite(site) {
  return Object.keys(RULES).map((id) => checkRule(id, site));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node tools/oaw-static.mjs <site folder>");
    process.exit(2);
  }
  const results = checkSite(await loadSite(path.resolve(dir)));
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.id} ${r.title}${r.ok ? "" : `: ${r.detail}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
