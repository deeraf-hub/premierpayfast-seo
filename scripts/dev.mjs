// Starts the API and the web dashboard together for local development.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

function run(name, args, color) {
  const child = spawn(npmCmd, args, { cwd: root, shell: process.platform === "win32", env: process.env });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        out.write(prefix + buf.slice(0, idx + 1));
        buf = buf.slice(idx + 1);
      }
    });
    stream.on("end", () => { if (buf) out.write(prefix + buf + "\n"); });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    process.stdout.write(`${prefix}exited with code ${code}\n`);
  });
  return child;
}

const api = run("api", ["run", "dev", "-w", "@ppf/api"], 36);
const web = run("web", ["run", "dev", "-w", "@ppf/web"], 35);

function shutdown() {
  api.kill();
  web.kill();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
