// Exports the live database to backups/ and checks that the file can be restored.
// With --local, exports the local development database instead.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const source = process.argv.includes("--local") ? "--local" : "--remote";
const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
const file = `backups/nudge-${source.slice(2)}-${stamp}.sql`;

// The file contains all task text, so only this user may read it.
process.umask(0o077);
mkdirSync("backups", { recursive: true });
execFileSync("npx", ["wrangler", "d1", "export", "DB", source, "--output", file], {
  stdio: ["ignore", "ignore", "inherit"],
});

const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
db.exec(readFileSync(file, "utf8"));
const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
const broken = db.prepare("PRAGMA foreign_key_check").all().length;
if (integrity !== "ok" || broken > 0) {
  console.error(`The backup is damaged: integrity ${integrity}, ${broken} broken links. Run it again.`);
  process.exit(1);
}

console.log(`Saved and checked ${file}`);
for (const table of ["categories", "projects", "recurrences", "tasks", "reminders", "task_events"]) {
  console.log(`  ${table}: ${db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n}`);
}
