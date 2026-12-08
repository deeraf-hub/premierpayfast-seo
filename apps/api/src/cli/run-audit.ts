/**
 * CLI: run a technical audit crawl without the dashboard.
 *   npm run audit:run -- --project 1 --mode full --max-pages 300
 *   npm run audit:run -- --domain premierpayfast.com --mode quick
 */
import { mkdirSync } from "node:fs";
import { config } from "../config.js";
import { closeDb, getDb } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";
import type { ProjectRow } from "../core/request.js";
import { runCrawl } from "../modules/crawler/crawl.js";
import { registerDefaultJobs } from "../modules/automation/jobs.js";
import { seedDatabase } from "../seed/index.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  mkdirSync(config.DATA_DIR, { recursive: true });
  const db = await getDb();
  await runMigrations(db);
  registerDefaultJobs();
  await seedDatabase(db, () => undefined);

  const mode = (arg("mode") as "full" | "quick" | undefined) ?? "full";
  const maxPages = arg("max-pages") ? Number(arg("max-pages")) : undefined;
  let project: ProjectRow | undefined;
  if (arg("project")) project = await db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", [Number(arg("project"))]);
  else if (arg("domain")) project = await db.get<ProjectRow>("SELECT * FROM projects WHERE domain = ?", [arg("domain")]);
  else project = await db.get<ProjectRow>("SELECT * FROM projects WHERE is_active = 1 ORDER BY id LIMIT 1");
  if (!project) throw new Error("No project found. Start the API once to seed the default project, or pass --project <id>.");

  console.log(`Auditing ${project.base_url} (project #${project.id}) in ${mode} mode...`);
  const result = await runCrawl(db, project, { mode, triggeredBy: "cli", settings: { maxPages }, log: (m) => console.log(`  ${m}`) });
  console.log("");
  console.log(`Status:        ${result.status}`);
  console.log(`Pages fetched: ${result.pagesCrawled}`);
  console.log(`Issues:        ${result.issues}`);
  console.log(`Health score:  ${result.healthScore ?? "n/a (no pages analysed)"}`);
  if (result.blocked) {
    console.log("");
    console.log("The site served a Cloudflare challenge to the crawler. Add a WAF custom rule that skips bot");
    console.log(`protection for User-Agent containing "${config.CRAWLER_USER_AGENT.split("/")[0]}" and run the audit again.`);
  }
  if (result.error) console.log(`Error: ${result.error}`);
  await closeDb();
  process.exit(result.status === "failed" ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
