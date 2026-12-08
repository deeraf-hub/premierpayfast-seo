// Starts the built API and web dashboard together (production mode, single host).
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function run(name, args) {
  const child = spawn(npmCmd, args, { cwd: root, shell: process.platform === "win32", stdio: "inherit", env: process.env });
  child.on("exit", (code) => console.log(`[${name}] exited with code ${code}`));
  return child;
}

const api = run("api", ["run", "start", "-w", "@ppf/api"]);
const web = run("web", ["run", "start", "-w", "@ppf/web"]);

function shutdown() { api.kill(); web.kill(); process.exit(0); }
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
