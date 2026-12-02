// Collects the facts the computer check is built from. Everything here only looks: no setting
// is changed, nothing needs admin rights, and nothing is sent anywhere.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

import { run, readText } from "./run.js";
import { cleanText } from "./text.js";
import { runWinScript, arr } from "./win.js";
import {
  parseMeminfo,
  parsePressure,
  parseProcStat,
  parseStatusMemory,
  parseDiskstats,
  parseMountinfo,
  mountFor,
  parseOsRelease,
  parsePs,
  parseMacMemory,
  parsePmset,
  parsePmsetTherm,
  parseDiskutil,
  parseSpPower,
  parseLinuxBattery,
} from "./parse.js";
import { groupApps } from "./apps.js";
import { gatherStartup, optionalCount } from "./startup.js";

const PLATFORM = process.platform;
export const SAMPLE_MS = 1500;
const CLK_TCK = 100; // Linux reports processor time in hundredths of a second
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n, d = 1) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// ---------- processor -------------------------------------------------------------------------

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const k of Object.keys(c.times)) total += c.times[k];
    idle += c.times.idle;
  }
  return { idle, total };
}

/** How busy all processor cores were, together, over the sample. */
export async function sampleCpu(ms = SAMPLE_MS) {
  const a = cpuTimes();
  await sleep(ms);
  const b = cpuTimes();
  const dt = b.total - a.total;
  const cores = os.cpus().length || os.availableParallelism?.() || 1;
  return { cores, usePct: dt > 0 ? round(clamp(100 * (1 - (b.idle - a.idle) / dt), 0, 100)) : null };
}

// ---------- drives ----------------------------------------------------------------------------

/** Size and free space of the drive a folder is on, in bytes. */
export function driveSpace(p) {
  try {
    const s = fs.statfsSync(p);
    const total = s.blocks * s.bsize;
    return total > 0 ? { total, free: s.bavail * s.bsize } : null;
  } catch {
    return null;
  }
}

const VIRTUAL = /QEMU|KVM|VMware|VirtualBox|innotek|Xen|Bochs|Parallels|Virtual Machine|Amazon EC2|Google Compute|OpenStack|Hyper-V|VBOX|Virtual/i;

/** Linux: the physical disk behind a mounted filesystem, whether it spins, and whether it is encrypted. */
export function linuxDevice(mount, sys = "/sys") {
  const out = { disk: null, rotational: null, encrypted: false, virtual: false };
  if (!mount) return out;
  let dir = null;
  try {
    dir = fs.realpathSync(`${sys}/dev/block/${mount.majmin}`);
  } catch {
    try {
      if (mount.source?.startsWith("/dev/")) dir = fs.realpathSync(`${sys}/class/block/${path.basename(fs.realpathSync(mount.source))}`);
    } catch {
      /* a filesystem without a block device (network, btrfs subvolume on an unknown device) */
    }
  }
  for (let depth = 0; dir && depth < 5; depth += 1) {
    if ((readText(`${dir}/dm/uuid`) || "").startsWith("CRYPT-")) out.encrypted = true;
    let slaves = [];
    try {
      slaves = fs.readdirSync(`${dir}/slaves`);
    } catch {
      /* not a stacked device */
    }
    if (!slaves.length) break;
    try {
      dir = fs.realpathSync(`${dir}/slaves/${slaves[0]}`);
    } catch {
      dir = null;
    }
  }
  if (!dir) return out;
  if (fs.existsSync(`${dir}/partition`)) dir = path.dirname(dir);
  out.disk = path.basename(dir);
  const rot = readText(`${dir}/queue/rotational`);
  out.rotational = rot === null ? null : rot.trim() === "1";
  const model = `${readText(`${dir}/device/model`) || ""} ${readText(`${dir}/device/vendor`) || ""}`;
  const dmi = `${readText(`${sys}/class/dmi/id/sys_vendor`) || ""} ${readText(`${sys}/class/dmi/id/product_name`) || ""}`;
  out.virtual = VIRTUAL.test(model) || VIRTUAL.test(dmi) || /^(vd|xvd)/.test(out.disk);
  return out;
}

// ---------- Linux -------------------------------------------------------------------------------

const INTERPRETER = /^(node|nodejs|python[\d.]*|java|ruby[\d.]*|perl[\d.]*|php[\d.]*|bash|sh|dash|zsh|fish|bun|deno)$/;
const INTERPRETER_NAME = { node: "Node.js programs", nodejs: "Node.js programs", python: "Python programs", java: "Java programs" };

/**
 * A Linux process's name. The kernel's short name (comm) is cut to 15 letters and is often a
 * thread name, so the program file's name is used when it can be read. Programs run by a
 * language runtime (node, python) keep the name they gave themselves, if they gave one.
 */
export function linuxProcessName(comm, exePath) {
  const exe = exePath ? path.basename(String(exePath).replace(/ \(deleted\)$/, "")) : null;
  if (!exe) return comm;
  if (!INTERPRETER.test(exe)) return exe;
  const own = comm && comm !== "MainThread" && !exe.startsWith(comm) && !comm.startsWith(exe.slice(0, 15));
  if (own) return comm.split(" ")[0];
  return INTERPRETER_NAME[exe.replace(/[\d.]+$/, "")] || exe;
}

function readLinuxProcs() {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync("/proc");
  } catch {
    return out;
  }
  for (const d of names) {
    if (!/^\d+$/.test(d)) continue;
    const st = parseProcStat(readText(`/proc/${d}/stat`));
    if (st) out.set(Number(d), st);
  }
  return out;
}

function exeOf(pid) {
  try {
    return fs.readlinkSync(`/proc/${pid}/exe`);
  } catch {
    return null; // someone else's process, or a kernel thread
  }
}

/** Times the processor was slowed down for heat since start-up (Intel only), or null. */
function throttleCount() {
  let total = null;
  try {
    for (const c of fs.readdirSync("/sys/devices/system/cpu")) {
      if (!/^cpu\d+$/.test(c)) continue;
      const v = readText(`/sys/devices/system/cpu/${c}/thermal_throttle/core_throttle_count`);
      if (v !== null && Number.isFinite(Number(v))) total = (total || 0) + Number(v);
    }
  } catch {
    /* no such folder on this machine */
  }
  return total;
}

function linuxBattery() {
  try {
    const base = "/sys/class/power_supply";
    const bat = fs.readdirSync(base).find((n) => /^BAT/i.test(n));
    if (!bat) return { present: false };
    const values = {};
    for (const k of ["energy_full", "energy_full_design", "charge_full", "charge_full_design", "cycle_count", "capacity", "status"]) values[k] = readText(`${base}/${bat}/${k}`);
    return parseLinuxBattery(values);
  } catch {
    return { present: false };
  }
}

async function linuxFacts() {
  const mounts = parseMountinfo(readText("/proc/self/mountinfo"));
  const dev = linuxDevice(mountFor(mounts, "/"));
  const p1 = readLinuxProcs();
  const d1 = parseDiskstats(readText("/proc/diskstats"));
  const th1 = throttleCount();
  const t1 = performance.now();
  await sleep(SAMPLE_MS);
  const p2 = readLinuxProcs();
  const d2 = parseDiskstats(readText("/proc/diskstats"));
  const th2 = throttleCount();
  const dt = (performance.now() - t1) / 1000;

  const procs = [];
  for (const [pid, b] of p2) {
    if (pid === process.pid) continue;
    const a = p1.get(pid);
    const cpu = a && a.name === b.name && dt > 0 ? ((b.ticks - a.ticks) / CLK_TCK / dt) * 100 : 0;
    procs.push({ name: b.kernel ? b.name : linuxProcessName(b.name, exeOf(pid)), cpu, mem: b.kernel ? 0 : parseStatusMemory(readText(`/proc/${pid}/status`)), kernel: b.kernel });
  }

  let busyPct = null;
  if (dev.disk && d1.has(dev.disk) && d2.has(dev.disk) && dt > 0) busyPct = round(clamp(((d2.get(dev.disk) - d1.get(dev.disk)) / (dt * 1000)) * 100, 0, 100));

  const mem = parseMeminfo(readText("/proc/meminfo"));
  const psi = parsePressure(readText("/proc/pressure/memory"));
  const rel = parseOsRelease(readText("/etc/os-release") || readText("/usr/lib/os-release"));
  const profile = (readText("/sys/firmware/acpi/platform_profile") || "").trim();
  return {
    osName: cleanText(rel.PRETTY_NAME, 48) || "Linux",
    procs,
    memory: mem
      ? { total: mem.total, available: mem.available, swapTotal: mem.swapTotal, swapUsed: mem.swapTotal - mem.swapFree, waitPct: psi ? psi.some10 : null, pressure: null, commitPct: null }
      : null,
    drive: { ...(driveSpace("/") || {}), kind: dev.virtual ? null : dev.rotational === null ? null : dev.rotational ? "hdd" : "ssd", health: null, busyPct, virtual: dev.virtual },
    restart: { pending: fs.existsSync("/var/run/reboot-required") ? true : fs.existsSync("/var/run") ? false : null, fastStartup: null },
    battery: linuxBattery(),
    power: { saver: profile ? profile === "low-power" : null, efficiencyMode: null },
    thermal: { speedLimit: null, throttledNow: th1 !== null && th2 !== null ? th2 > th1 : null },
  };
}

// ---------- macOS ---------------------------------------------------------------------------------

async function macFacts() {
  const [ps, mem, pm, therm, du, sp, ver] = await Promise.all([
    run("ps", ["-axo", "pid=,pcpu=,rss=,comm="]),
    run("sysctl", ["kern.memorystatus_vm_pressure_level", "kern.memorystatus_level", "vm.swapusage"]),
    run("pmset", ["-g"]),
    run("pmset", ["-g", "therm"]),
    run("diskutil", ["info", "/"]),
    run("system_profiler", ["-json", "SPPowerDataType"], { timeoutMs: 8000 }),
    run("sw_vers", ["-productVersion"]),
  ]);
  const procs = parsePs(ps.stdout)
    .filter((p) => p.pid !== process.pid && p.name !== "/bin/ps" && p.name !== "ps")
    .map((p) => ({ name: p.name, cpu: p.cpu, mem: p.mem }));
  const m = parseMacMemory(mem.stdout);
  const total = os.totalmem();
  const disk = parseDiskutil(du.stdout);
  const battery = parseSpPower(sp.stdout);
  const low = parsePmset(pm.stdout).lowPower;
  const pressure = m.pressureLevel === 4 ? "critical" : m.pressureLevel === 2 ? "warn" : m.pressureLevel === 1 ? "normal" : null;
  return {
    osName: `macOS ${ver.stdout.trim() || ""}`.trim(),
    procs,
    memory: { total, available: m.freePct === null ? null : (total * m.freePct) / 100, swapTotal: m.swapTotal, swapUsed: m.swapUsed, waitPct: null, pressure, commitPct: null },
    drive: {
      ...(driveSpace("/System/Volumes/Data") || driveSpace("/") || {}),
      kind: disk.solidState === null ? null : disk.solidState ? "ssd" : "hdd",
      health: disk.health,
      busyPct: null,
      virtual: false,
    },
    restart: { pending: null, fastStartup: null },
    battery,
    power: { saver: low ?? battery.lowPower ?? null, efficiencyMode: null },
    thermal: { speedLimit: parsePmsetTherm(therm.stdout).speedLimit, throttledNow: null },
  };
}

// ---------- Windows ---------------------------------------------------------------------------

const POWER_SAVER_SCHEME = "a1841308-3541-4fab-bc81-f71556f20b4a";
const EFFICIENCY_OVERLAY = "961cc777-2547-4f9d-8174-7d86181b8a7a";

/**
 * Memory as Windows itself counts it (GlobalMemoryStatusEx, which Node reads): total and available.
 * It needs no WMI, so it is there when WMI refuses or is broken. Windows only: on a Mac, "free" is
 * far below what is really available.
 */
export function winMemoryFallback(total = os.totalmem(), available = os.freemem()) {
  return { total, available, swapTotal: null, swapUsed: null, waitPct: null, pressure: null, commitPct: null };
}

/** The JSON from src/win/computer.ps1 -> the same shape the other systems produce. */
export function normalizeWinComputer(j, systemDrive = process.env.SystemDrive || "C:") {
  if (!j) return null;
  const o = j.os || {};
  const total = Number.isFinite(o.totalKb) ? o.totalKb * 1024 : null;
  const commitPct = o.commitLimitKb > 0 && Number.isFinite(o.commitFreeKb) ? round(100 * (1 - o.commitFreeKb / o.commitLimitKb)) : null;
  const disks = arr(j.disks);
  const sys = disks.find((d) => String(d.id) === String(j.sysDisk)) || (disks.filter((d) => d.bus !== 7).length === 1 ? disks.filter((d) => d.bus !== 7)[0] : null);
  const classic = arr(j.drives).find((d) => d.index === j.sysDisk) || (arr(j.drives).length === 1 ? arr(j.drives)[0] : null);
  let health = null;
  if (sys) health = sys.health === 0 ? "ok" : sys.health === 1 ? "warn" : sys.health === 2 ? "failing" : null;
  if (classic && /pred\s*fail/i.test(classic.status || "")) health = "failing";
  else if (health === null && classic && /^ok$/i.test(classic.status || "")) health = "ok";
  const b = j.battery;
  const onBattery = b?.present ? b.status === 1 : null;
  const overlay = onBattery ? j.power?.overlayDc : j.power?.overlayAc;
  return {
    osName: cleanText(String(o.caption || "Windows").replace(/^Microsoft\s+/, ""), 48) || "Windows",
    procs: arr(j.procs).map((p) => ({ name: p.n, cpu: p.c, mem: p.m })),
    memory: total
      ? { total, available: Number.isFinite(o.freeKb) ? o.freeKb * 1024 : null, swapTotal: null, swapUsed: null, waitPct: null, pressure: null, commitPct }
      : null,
    drive: {
      ...(driveSpace(`${systemDrive}\\`) || {}),
      kind: sys ? (sys.media === 3 ? "hdd" : sys.media === 4 || sys.media === 5 ? "ssd" : null) : null,
      health,
      busyPct: Number.isFinite(j.diskBusy) ? j.diskBusy : null,
      virtual: /virtual/i.test(String(j.model || "")),
    },
    restart: {
      pending: j.restartUpdate === null && j.restartServicing === null ? null : Boolean(j.restartUpdate || j.restartServicing),
      fastStartup: j.fastStartup === null || j.fastStartup === undefined ? null : j.fastStartup === 1,
    },
    battery: b?.present
      ? {
          present: true,
          healthPct: b.full > 0 && b.design > 0 ? Math.min(100, Math.round((b.full / b.design) * 100)) : null,
          cycles: Number.isFinite(b.cycles) && b.cycles > 0 ? b.cycles : null,
          percent: Number.isFinite(b.percent) ? b.percent : null,
          onBattery,
          condition: null,
        }
      : { present: false },
    power: {
      saver: j.energySaver ? j.energySaver === "On" : j.power ? String(j.power.scheme).toLowerCase() === POWER_SAVER_SCHEME : null,
      efficiencyMode: overlay ? String(overlay).toLowerCase() === EFFICIENCY_OVERLAY : null,
    },
    thermal: { speedLimit: null, throttledNow: null },
    wmiRefused: j.wmi === false,
  };
}

async function winFacts() {
  const f = normalizeWinComputer(await runWinScript("computer"));
  if (f && !f.memory) f.memory = winMemoryFallback();
  return f;
}

// ---------- everything ------------------------------------------------------------------------

export async function gatherComputer() {
  const t0 = performance.now();
  const specific = PLATFORM === "linux" ? linuxFacts() : PLATFORM === "darwin" ? macFacts() : PLATFORM === "win32" ? winFacts() : Promise.resolve(null);
  const [cpu, f, startup] = await Promise.all([sampleCpu(), specific.catch(() => null), gatherStartup().catch(() => null)]);
  const facts = f || { osName: PLATFORM, procs: [], memory: PLATFORM === "win32" ? winMemoryFallback() : null, drive: driveSpace(os.homedir()) || {}, restart: { pending: null }, battery: { present: false }, power: {}, thermal: {} };
  const { procs, ...rest } = facts;
  return {
    platform: PLATFORM,
    seconds: Math.round((performance.now() - t0) / 1000),
    cores: cpu.cores,
    cpu: { usePct: cpu.usePct },
    apps: groupApps(PLATFORM, procs, cpu.cores),
    processCount: procs.length,
    uptimeSec: Math.round(os.uptime()),
    startup: startup?.readable ? { count: optionalCount(startup.items), readable: true } : { count: null, readable: false },
    incomplete: !f,
    ...rest,
  };
}
