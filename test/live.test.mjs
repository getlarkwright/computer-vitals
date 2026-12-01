// Runs against the real system the tests are on (Linux, macOS and Windows in CI), so the code
// meets real program output and a real disk, not only the recorded files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { gatherComputer, sampleCpu, driveSpace } from "../src/lib/gather.js";
import { renderComputer } from "../src/lib/report.js";
import { diagnose } from "../src/lib/diagnose.js";
import { gatherStartup, renderStartup } from "../src/lib/startup.js";
import { gatherSafety, renderSafety, assess } from "../src/lib/safety.js";
import { gatherDisk, renderDisk, standardPlaces } from "../src/lib/disk.js";
import { runWinScript } from "../src/lib/win.js";

const KNOWN = ["linux", "darwin", "win32"].includes(process.platform);

test("the processor sample gives a percentage and a core count", async () => {
  const c = await sampleCpu(300);
  assert.ok(c.cores >= 1);
  assert.ok(c.usePct === null || (c.usePct >= 0 && c.usePct <= 100));
});

test("the computer check reads this system", { skip: !KNOWN && "not a system this tool knows" }, async () => {
  const f = await gatherComputer();
  assert.equal(f.incomplete, false, "the facts for this system must be readable");
  assert.ok(f.memory.total > 256 * 1024 ** 2, "memory size");
  assert.ok(f.apps.length > 0, "at least one running program was seen");
  assert.ok(f.apps.every((a) => typeof a.name === "string" && a.name.length > 0 && Number.isFinite(a.cpuPct) && Number.isFinite(a.memBytes)));
  assert.ok(f.apps.some((a) => a.memBytes > 0), "memory use per program");
  assert.ok(f.drive.total > 0 && f.drive.free >= 0 && f.drive.free <= f.drive.total, `system drive: ${JSON.stringify(f.drive)}`);
  assert.ok(f.uptimeSec > 0);
  const d = diagnose(f);
  assert.equal(typeof d.verdict.code, "string");
  const text = renderComputer(f);
  assert.match(text, /^Computer Vitals: computer check \(/);
  assert.match(text, /\nVerdict: .+\n/);
  assert.match(text, /Measurements \(/);
});

test("Windows: every script hands back its facts", { skip: process.platform !== "win32" && "Windows only" }, async () => {
  for (const name of ["computer", "startup", "safety", "folders"]) {
    const j = await runWinScript(name);
    assert.ok(j && typeof j === "object", `${name}.ps1 printed no JSON`);
  }
  const c = await runWinScript("computer");
  assert.ok(c.os && c.os.totalKb > 0, "operating system facts");
  assert.ok(Array.isArray(c.procs) && c.procs.length > 5, "the list of programs");
  const f = await runWinScript("folders");
  assert.match(f.systemDrive, /^[A-Za-z]:$/);
  assert.ok(f.folders && typeof f.folders.documents === "string");
});

test("startup, safety and disk checks run end to end here", async () => {
  const s = await gatherStartup();
  assert.equal(typeof s.readable, "boolean");
  assert.match(renderStartup(s), /^Computer Vitals: startup check/);

  const safe = await gatherSafety();
  const text = renderSafety(safe);
  assert.match(text, /^Computer Vitals: safety check/);
  if (KNOWN) {
    assert.ok(!safe.failed, "the safety facts for this system must be readable");
    assert.ok(assess(safe).findings.length >= 4, text);
    assert.match(text, /It is not a virus scan/);
  }

  const where = await standardPlaces();
  assert.ok(where.places.some((p) => p.key === "downloads"));
  assert.ok(where.drives.length >= 1, "at least the system drive");
  const disk = await gatherDisk({ budgetMs: 4000, info: where });
  const report = renderDisk(disk);
  assert.match(report, /^Computer Vitals: disk space check/);
  assert.match(report, /Drives\n {2}.+ free of .+ full\)/);
  assert.ok(driveSpace(process.cwd()).total > 0);
});

function mcp(messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url))], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    const replies = new Map();
    child.stdout.on("data", (d) => {
      out += d;
      let i;
      while ((i = out.indexOf("\n")) >= 0) {
        const line = out.slice(0, i);
        out = out.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined) replies.set(msg.id, msg);
        if (replies.size === messages.filter((m) => m.id !== undefined).length) {
          child.kill();
          resolve(replies);
        }
      }
    });
    child.on("error", reject);
    setTimeout(() => {
      child.kill();
      reject(new Error("MCP server did not answer in time"));
    }, 90000).unref();
    for (const m of messages) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  });
}

test("the MCP server lists its five read-only tools and answers calls", async () => {
  const r = await mcp([
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "tools/call", params: { name: "check_startup", arguments: {} } },
    { id: 4, method: "tools/call", params: { name: "find_large_files", arguments: { folder: "../../../etc" } } },
    { id: 5, method: "tools/call", params: { name: "find_large_files", arguments: {} } },
    { id: 6, method: "tools/call", params: { name: "no_such_tool", arguments: {} } },
  ]);
  assert.equal(r.get(1).result.serverInfo.name, "computer-vitals");
  const tools = r.get(2).result.tools;
  assert.deepEqual(tools.map((t) => t.name), ["check_computer", "check_disk", "find_large_files", "check_startup", "check_safety"]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint === true && t.annotations.openWorldHint === false));
  assert.deepEqual(tools[2].inputSchema.properties.folder.enum, ["downloads", "desktop", "documents", "pictures", "videos", "music"]);
  assert.match(tools[2].description, /shares those file names/);
  assert.match(r.get(3).result.content[0].text, /^Computer Vitals: startup check/);
  assert.match(r.get(4).result.content[0].text, /I can only look in one of these folders/);
  assert.match(r.get(5).result.content[0].text, /I can only look in one of these folders/);
  assert.equal(r.get(6).result.isError, true);
});
