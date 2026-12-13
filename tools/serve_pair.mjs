// Serves the two built desks for local checks, each on its own address, with the headers the
// skill asks for (tools/official/serve_site.mjs). It stops by itself after --minutes, and it
// stops its children when it ends, so nothing is left running.
//
//   node tools/serve_pair.mjs <dist folder> [--minutes 20] [--ada 4731] [--ben 4732]
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dist = args[0];
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
if (!dist) { console.error("usage: node tools/serve_pair.mjs <dist folder> [--minutes 20]"); process.exit(2); }
const minutes = Number(opt("minutes", "20"));

const children = [
  ["ada", "127.0.0.1", opt("ada", "4731")],
  ["ben", "127.0.0.1", opt("ben", "4732")],
].map(([key, host, port]) => {
  const child = spawn(process.execPath, [path.join(here, "official/serve_site.mjs"), path.join(dist, key), "--host", host, "--port", port], { stdio: ["ignore", "inherit", "inherit"] });
  console.log(`${key}: http://${key === "ben" ? "localhost" : host}:${port}/`);
  return child;
});

const stop = () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* already gone */ } process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("exit", () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* already gone */ } });
setTimeout(stop, minutes * 60_000);
