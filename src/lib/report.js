// The text report for check_computer. The first part is written for the person; the measurements
// at the end are for whoever helps them. The computer's name, user names and serial numbers are
// never included.
import { diagnose, pct } from "./diagnose.js";
import { memSize, diskSize } from "./units.js";
import { topBy } from "./apps.js";

const MARK = { problem: "[problem]", warning: "[warning]", note: "[note]   ", ok: "[ok]     " };

export function measurements(f) {
  const out = [];
  const when = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  out.push(`Measurements (${when})`);
  out.push(`  Processor: ${pct(f.cpu?.usePct)} busy over about 2 seconds, ${f.cores} core${f.cores === 1 ? "" : "s"}`);
  const apps = (f.apps || []).filter((a) => a.kind !== "self");
  const cpu = topBy(apps, "cpuPct", 5).filter((a) => a.cpuPct >= 1);
  if (cpu.length) out.push(`  Busiest programs: ${cpu.map((a) => `${a.name} ${pct(a.cpuPct)}`).join("; ")}`);
  const m = f.memory;
  if (m?.total) {
    const bits = [`${memSize(m.total)} installed`];
    if (m.available !== null && m.available !== undefined) bits.push(`${memSize(m.available)} available`);
    if (m.pressure) bits.push(`pressure ${m.pressure === "warn" ? "warning" : m.pressure}`);
    if (m.swapUsed !== null && m.swapUsed !== undefined && m.swapTotal) bits.push(`${memSize(m.swapUsed)} of ${memSize(m.swapTotal)} swap used`);
    if (m.commitPct !== null && m.commitPct !== undefined) bits.push(`${Math.round(m.commitPct)}% of the commit limit used`);
    if (m.waitPct !== null && m.waitPct !== undefined) bits.push(`programs waited for memory ${m.waitPct}% of the last 10 s`);
    out.push(`  Memory: ${bits.join(", ")}`);
  }
  const mem = topBy(apps, "memBytes", 5).filter((a) => a.memBytes >= 100 * 1024 ** 2);
  if (mem.length) out.push(`  Most memory: ${mem.map((a) => `${a.name} ${memSize(a.memBytes)}${a.count > 1 ? ` in ${a.count} processes` : ""}`).join("; ")}`);
  const d = f.drive || {};
  if (Number.isFinite(d.total)) {
    const bits = [`${diskSize(d.free, f.platform)} free of ${diskSize(d.total, f.platform)}`];
    if (d.virtual) bits.push("virtual disk");
    else if (d.kind) bits.push(d.kind === "ssd" ? "SSD" : "spinning hard drive");
    if (d.health) bits.push(`health ${d.health === "ok" ? "good" : d.health === "warn" ? "warning" : "FAILING"}`);
    if (d.busyPct !== null && d.busyPct !== undefined) bits.push(`${Math.round(d.busyPct)}% busy`);
    out.push(`  System drive: ${bits.join(", ")}`);
  }
  if (Number.isFinite(f.uptimeSec)) out.push(`  Running since last restart: ${Math.floor(f.uptimeSec / 86400)} days ${Math.floor((f.uptimeSec % 86400) / 3600)} hours${f.restart?.pending ? ", restart pending for updates" : ""}`);
  const b = f.battery || {};
  if (b.present) {
    const bits = [];
    if (b.percent !== null && b.percent !== undefined) bits.push(`${b.percent}% charged`);
    if (b.onBattery !== null && b.onBattery !== undefined) bits.push(b.onBattery ? "on battery" : "plugged in");
    bits.push(b.healthPct !== null && b.healthPct !== undefined ? `holds ${b.healthPct}% of original capacity` : "wear not readable here");
    if (b.cycles) bits.push(`${b.cycles} charge cycles`);
    if (b.condition) bits.push(`condition: ${b.condition}`);
    out.push(`  Battery: ${bits.join(", ")}`);
  }
  if (f.power?.saver !== null && f.power?.saver !== undefined) out.push(`  Battery-saving mode: ${f.power.saver ? "on" : "off"}`);
  if (f.thermal?.speedLimit !== null && f.thermal?.speedLimit !== undefined) out.push(`  Processor speed limit for heat: ${f.thermal.speedLimit}%`);
  if (f.startup?.count !== null && f.startup?.count !== undefined) out.push(`  Optional startup programs turned on: ${f.startup.count}`);
  out.push(`  Programs running: ${f.processCount ?? "?"} processes`);
  return out;
}

export function renderComputer(f) {
  const d = diagnose(f);
  const about = [f.osName || f.platform];
  if (f.memory?.total) about.push(`${memSize(f.memory.total)} memory`);
  const lines = [`Computer Vitals: computer check (${about.join(", ")}; took ${f.seconds} s)`, "", `Verdict: ${d.verdict.title}`, "", "What I found"];
  const order = { problem: 0, warning: 1, note: 2, ok: 3 };
  for (const x of [...d.findings].sort((a, b) => order[a.level] - order[b.level])) lines.push(`${MARK[x.level]} ${x.text}`);
  if (d.steps.length) {
    lines.push("", "What to do");
    d.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  }
  lines.push("", ...measurements(f), "", "This was one look, a few seconds long. Nothing was changed.");
  return lines.join("\n");
}
