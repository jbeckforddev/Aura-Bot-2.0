import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import assert from "node:assert/strict";
const sandbox = mkdtempSync(join(tmpdir(), "aura-ranks-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
process.env.AURA_LOG_FILE = join(sandbox, "test.log");
await import("../config.ts");
globalThis.DATA_BASE_DIR = sandbox;
await import("../database/AuraDB.ts");
const sql = new Database(join(sandbox, "Aura.db"));
const insert = sql.prepare(
  "INSERT INTO users(jid,lid,phone_number,username,coins,bank,aura_points,data) VALUES(?,?,?,?,?,?,?,?)",
);
sql.transaction(() => {
  for (let i = 1; i <= 20000; i++)
    insert.run(
      i + "@s.whatsapp.net",
      i + 50000 + "@lid",
      String(i),
      "User" + i,
      i,
      1,
      i,
      JSON.stringify(i === 19501 ? { economy: { bolsillo: 99999999 } } : {}),
    );
})();
sql.close();
const participants = Array.from({ length: 500 }, (_, i) => ({
  id: 69501 + i + "@lid",
}));
participants.push({ id: "999999@lid" }, { id: "19501@s.whatsapp.net" });
for (const file of ["economy/baltop", "profile/eboard"]) {
  const { default: plugin } = await import("../cmd/" + file + ".ts");
  const ctx = {
    sock: { user: { id: "20000@s.whatsapp.net" } },
    from: "42@g.us",
    groupMeta: { participants },
    args: [],
    reply: (x) => x,
  };
  global.gc?.();
  const mem = process.memoryUsage().rss;
  const start = performance.now();
  const report = await plugin.run(ctx);
  console.log(
    file,
    Math.round(performance.now() - start),
    "ms",
    Math.round((process.resourceUsage().maxRSS * 1024 - mem) / 1048576),
    "MiB peak above starting RSS",
  );
  assert.match(report, /User19999/);
  assert.doesNotMatch(report, /User20000/);
  assert.equal(
    (report.match(/User19501\b/g) ?? []).length,
    file.includes("baltop") ? 1 : 0,
  );
  const second = await plugin.run({ ...ctx, args: ["2"] });
  assert.match(second, /User19988/);
  assert.doesNotMatch(second, /User19999/);
  const missing = await plugin.run({ ...ctx, args: ["9999999"] });
  assert.doesNotMatch(missing, /User19999/);
  if (file.includes("baltop"))
    assert.ok(
      report.includes("User19501") &&
        report.indexOf("User19501") < report.indexOf("User19999"),
    );
}
process.exit(0);
