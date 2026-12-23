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

// Ben's desk is built for `localhost`, so that is the address to open, not 127.0.0.1.
const children = [
  ["Ada", "ada", "127.0.0.1", opt("ada", "4731")],
  ["Ben", "ben", "localhost", opt("ben", "4732")],
].map(([name, key, openAs, port]) => {
  const child = spawn(process.execPath, [path.join(here, "official/serve_site.mjs"), path.join(dist, key), "--host", "127.0.0.1", "--open-as", openAs, "--port", port], { stdio: ["ignore", "pipe", "inherit"] });
  child.stdout.on("data", (line) => process.stdout.write(`${name}: ${line}`));
  child.on("exit", (code) => {
    if (!code) return;
    console.error("Both desks stopped. If a port is taken, build for two other ports and pass them here:");
    console.error("  npm run build -- --ada-origin http://127.0.0.1:4741 --ben-origin http://localhost:4742");
    console.error("  node tools/serve_pair.mjs dist --ada 4741 --ben 4742");
    stop(code);
  });
  return child;
});

const stop = (code = 0) => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* already gone */ } process.exit(code); };
process.on("SIGTERM", () => stop());
process.on("SIGINT", () => stop());
process.on("exit", () => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* already gone */ } });
setTimeout(() => stop(), minutes * 60_000);
console.log(`Both desks stop with Ctrl+C, or by themselves after ${minutes} minutes (--minutes 60 for longer).`);
