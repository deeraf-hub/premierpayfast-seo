// Copies non-TypeScript assets (SQL migrations, templates) into dist after tsc.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const pairs = [
  ["src/db/migrations", "dist/db/migrations"],
  ["src/modules/reports/templates", "dist/modules/reports/templates"],
];
for (const [from, to] of pairs) {
  const src = path.join(root, from);
  const dest = path.join(root, to);
  if (!existsSync(src)) continue;
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log(`copied ${from} -> ${to}`);
}
