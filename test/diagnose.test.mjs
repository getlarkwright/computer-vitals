// The verdict rules, fed made-up facts: one healthy computer, then one thing broken at a time.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { diagnose, memoryState, diskState, LIMITS } from "../src/lib/diagnose.js";
import { renderComputer } from "../src/lib/report.js";
import { groupApps, identify, macAppName, topBy } from "../src/lib/apps.js";
import { normalizeWinComputer, winMemoryFallback } from "../src/lib/gather.js";
import { parsePs } from "../src/lib/parse.js";
import { memSize, diskSize } from "../src/lib/units.js";

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const GB = 1024 ** 3;
const app = (name, cpuPct, memGb = 0.5, extra = {}) => ({ name, kind: "app", note: null, count: 1, cpuPct, corePct: cpuPct * 8, memBytes: memGb * GB, ...extra });

function healthy(over = {}) {
  const base = {
    platform: "win32",
    seconds: 5,
    cores: 8,
    osName: "Windows 11 Home",
    cpu: { usePct: 7 },
    apps: [app("Google Chrome", 3, 1.2, { kind: "browser", count: 14 }), app("Windows background services", 2, 0.9, { kind: "system", count: 90 }), app("Spotify", 1, 0.2)],
    processCount: 180,
    memory: { total: 16 * GB, available: 9 * GB, swapTotal: null, swapUsed: null, waitPct: null, pressure: null, commitPct: 48 },
    drive: { total: 476 * GB, free: 230 * GB, kind: "ssd", health: "ok", busyPct: 2, virtual: false },
    uptimeSec: 3 * 86400,
    restart: { pending: false, fastStartup: true },
    battery: { present: true, healthPct: 93, cycles: 120, percent: 80, onBattery: false, condition: null },
    power: { saver: false, efficiencyMode: false },
    thermal: { speedLimit: null, throttledNow: null },
    startup: { count: 4, readable: true },
  };
  return { ...base, ...over };
}
const code = (f) => diagnose(f).verdict.code;

test("a healthy computer says so, with no problems or warnings, and points at the internet connection", () => {
  const d = diagnose(healthy());
  assert.equal(d.verdict.code, "healthy");
  assert.equal(d.verdict.title, "Nothing on this computer explains slowness right now.");
  assert.ok(!d.findings.some((x) => x.level === "problem" || x.level === "warning"));
  assert.ok(d.steps.some((s) => /internet connection/.test(s) && /Home Net Doctor/.test(s)));
  assert.ok(d.steps.some((s) => /run this check again while it is slow/.test(s)));
});

test("a drive that reports it is failing comes before everything else", () => {
  const f = healthy({ drive: { ...healthy().drive, health: "failing", free: 1 * GB }, memory: { ...healthy().memory, available: 0.2 * GB } });
  const d = diagnose(f);
  assert.equal(d.verdict.code, "drive_failing");
  assert.match(d.steps[0], /Copy your important files/);
});

test("system drive almost full, and getting full", () => {
  const full = diagnose(healthy({ drive: { ...healthy().drive, free: 3 * GB } }));
  assert.equal(full.verdict.code, "disk_full");
  assert.match(full.verdict.title, /3 GB left/);
  assert.equal(code(healthy({ drive: { ...healthy().drive, total: 128 * GB, free: 12 * GB } })), "warning_disk");
  assert.equal(code(healthy({ drive: { ...healthy().drive, free: 12 * GB } })), "disk_full", "97% full with 12 GB left is too little for updates");
  // Percent alone does not condemn a huge drive: 3% of 4 TB is still 120 GB.
  assert.equal(diskState({ total: 4000 * GB, free: 120 * GB }), "ok");
  assert.equal(diskState({ total: 32 * GB, free: 4 * GB }), "full");
  assert.equal(diskState({}), null);
});

test("memory: out, tight, and fine, with the biggest users named", () => {
  const out = diagnose(healthy({ memory: { ...healthy().memory, available: 0.5 * GB, commitPct: 97 }, apps: [app("Google Chrome", 3, 7.5, { kind: "browser", count: 40 }), app("Microsoft Teams", 1, 1.4)] }));
  assert.equal(out.verdict.code, "memory_out");
  assert.match(out.steps[0], /Google Chrome, 7\.5 GB; Microsoft Teams, 1\.4 GB/);
  assert.ok(out.steps.some((s) => /browser tabs/.test(s)));
  // System parts can be big, but they are never offered as something to close.
  const sys = diagnose(healthy({ memory: { ...healthy().memory, available: 0.3 * GB, commitPct: 97 }, apps: [app("Windows background services", 1, 3, { kind: "system" }), app("Windows memory compression", 1, 2, { kind: "system" }), app("Spotify", 1, 0.4)] }));
  assert.match(sys.steps[0], /starting with the biggest: Spotify, 410 MB\.$/);
  assert.ok(!/background services|compression/.test(sys.steps.join(" ") + sys.findings.find((x) => x.area === "memory").text));
  assert.equal(code(healthy({ memory: { ...healthy().memory, available: 2 * GB } })), "warning_memory");
  assert.equal(memoryState({ total: 8 * GB, available: 4 * GB, waitPct: 30 }, "linux"), "out", "programs waiting for memory");
  assert.equal(memoryState({ total: 8 * GB, available: 4 * GB, commitPct: 50 }, "win32"), "ok");
  assert.equal(memoryState(null, "linux"), null);
});

test("macOS memory follows macOS's own pressure reading, not a free-memory number (real MacBook run)", () => {
  const procs = parsePs(fx("mac-ps.txt")).map((p) => ({ name: p.name, cpu: p.cpu, mem: p.mem }));
  const f = healthy({
    platform: "darwin",
    osName: "macOS 27.2.1",
    cores: 10,
    cpu: { usePct: 14 },
    apps: groupApps("darwin", procs, 10),
    // 33% of 16 GB counted as available, yet macOS is in its warning zone with 11.5 GB pushed to disk.
    memory: { total: 16 * GB, available: 5.3 * GB, swapTotal: 13 * GB, swapUsed: 11.5 * GB, waitPct: null, pressure: "warn", commitPct: null },
    restart: { pending: null },
    uptimeSec: 19 * 86400,
  });
  const d = diagnose(f);
  assert.equal(d.verdict.code, "memory_short");
  const finding = d.findings.find((x) => x.area === "memory");
  assert.equal(finding.level, "problem");
  assert.match(finding.text, /warning zone \(yellow in Activity Monitor\) and has moved 11\.5 GB of work out to the disk/);
  assert.ok(!/is free|available/.test(finding.text), "it must not say memory is full and quote gigabytes free in the same breath");
  assert.match(d.steps.join(" "), /Restart the Mac/);
  // Warning zone with little pushed to disk is only a warning; critical is out.
  assert.equal(code({ ...f, memory: { ...f.memory, swapUsed: 1 * GB } }), "warning_memory");
  assert.equal(code({ ...f, memory: { ...f.memory, pressure: "critical" } }), "memory_out");
  assert.equal(memoryState({ total: 16 * GB, available: 1 * GB, pressure: "normal" }, "darwin"), "ok");
});

test("one program using most of the processor: an ordinary app, a system part, and temporary background work", () => {
  const stuck = diagnose(healthy({ cpu: { usePct: 71 }, apps: [app("Photo Editor", 64, 2), ...healthy().apps] }));
  assert.equal(stuck.verdict.code, "runaway");
  assert.match(stuck.verdict.title, /Photo Editor \(64%\)/);
  assert.match(stuck.steps.join(" "), /quit it \(save your work first\)/);
  assert.match(stuck.steps.join(" "), /Ctrl\+Shift\+Esc/);

  const system = diagnose(healthy({ cpu: { usePct: 70 }, apps: [app("Windows itself (System)", 60, 0.1, { kind: "system" })] }));
  assert.equal(system.verdict.code, "runaway");
  assert.ok(system.steps.some((s) => /do not try to end it/.test(s)));
  assert.ok(!system.steps.some((s) => /quit it/.test(s)));

  const scan = groupApps("win32", [{ name: "MsMpEng", cpu: 520, mem: 300 * 1024 ** 2 }, { name: "chrome#3", cpu: 10, mem: GB }], 8);
  const busy = diagnose(healthy({ cpu: { usePct: 72 }, apps: scan }));
  assert.equal(busy.verdict.code, "background");
  assert.match(busy.verdict.title, /Windows Security \(virus scan\)\. This is temporary/);
  assert.ok(busy.findings.some((x) => /do not turn it off/.test(x.text)));
  assert.match(busy.steps[0], /finishes by itself/);
});

test("flat out with no single culprit, and one busy core on a many-core machine", () => {
  const many = diagnose(healthy({ cpu: { usePct: 96 }, apps: [app("A", 30), app("B", 28), app("C", 25)] }));
  assert.equal(many.verdict.code, "cpu_busy");
  assert.match(many.verdict.title, /\(A, B, C\)/);
  // One core's worth on a many-core machine is normal work: a note, never the verdict.
  const one = diagnose(healthy({ cpu: { usePct: 15 }, apps: [app("Video Call", 12.5, 0.4, { corePct: 100 })] }));
  assert.equal(one.verdict.code, "healthy");
  assert.ok(one.findings.some((x) => x.level === "note" && /Video Call is using about one whole processor core\. That is normal while it is doing real work/.test(x.text)));
});

test("the check's own helpers are never blamed", () => {
  const apps = groupApps("win32", [{ name: "WmiPrvSE#2", cpu: 700, mem: 1 }, { name: "chrome", cpu: 8, mem: GB }], 8);
  const d = diagnose(healthy({ cpu: { usePct: 20 }, apps }));
  assert.equal(d.verdict.code, "healthy");
  assert.ok(!d.findings.some((x) => /system information service/.test(x.text)));
});

test("heat: a speed limit, throttling right now, or kernel_task holding the processor back", () => {
  const limited = diagnose(healthy({ platform: "darwin", thermal: { speedLimit: 62, throttledNow: null } }));
  assert.equal(limited.verdict.code, "heat");
  assert.ok(limited.findings.some((x) => /speed limited to 62%/.test(x.text)));
  assert.match(limited.steps[0], /hard, flat surface/);
  assert.equal(code(healthy({ platform: "linux", thermal: { speedLimit: null, throttledNow: true } })), "heat");
  const kt = groupApps("darwin", [{ name: "kernel_task", cpu: 310, mem: 1 }], 8);
  const d = diagnose(healthy({ platform: "darwin", cpu: { usePct: 45 }, apps: kt }));
  assert.equal(d.verdict.code, "heat");
  assert.ok(!d.steps.some((s) => /quit/i.test(s)), "kernel_task is never something to quit");
  // A runaway app that is also making the machine hot is blamed first.
  assert.equal(code(healthy({ cpu: { usePct: 80 }, apps: [app("Video Export", 70)], thermal: { speedLimit: 80 } })), "runaway");
});

test("disk flat out, battery-saving mode, and a spinning hard drive", () => {
  assert.equal(code(healthy({ drive: { ...healthy().drive, busyPct: 99 } })), "disk_busy");
  const saver = diagnose(healthy({ power: { saver: true } }));
  assert.equal(saver.verdict.code, "low_power");
  assert.match(saver.steps[0], /Energy saver off/);
  const hdd = diagnose(healthy({ drive: { ...healthy().drive, kind: "hdd" } }));
  assert.equal(hdd.verdict.code, "hdd");
  assert.match(hdd.steps[0], /solid-state drive \(SSD\)/);
  // A virtual machine's disk is never called an old hard drive.
  const vm = diagnose(healthy({ drive: { ...healthy().drive, kind: null, health: null, virtual: true } }));
  assert.equal(vm.verdict.code, "healthy");
  assert.ok(vm.findings.some((x) => /virtual machine/.test(x.text)));
  // Seen on GitHub's Windows runner: the host reports its virtual disk as a healthy SSD. Saying so
  // right after "cannot be read" contradicts the note.
  const vmSsd = diagnose(healthy({ drive: { ...healthy().drive, kind: "ssd", health: "ok", virtual: true } }));
  assert.ok(!vmSsd.findings.some((x) => /solid-state|reports good health/.test(x.text)), JSON.stringify(vmSsd.findings));
  // Busy and spinning: the SSD advice comes along.
  assert.ok(diagnose(healthy({ drive: { ...healthy().drive, kind: "hdd", busyPct: 100 } })).steps.some((s) => /SSD/.test(s)));
});

test("restarts: pending for updates, and overdue with the Windows Fast Startup explanation", () => {
  assert.equal(code(healthy({ restart: { pending: true, fastStartup: true } })), "restart_pending");
  const d = diagnose(healthy({ uptimeSec: 23 * 86400 }));
  assert.equal(d.verdict.code, "restart_overdue");
  assert.ok(d.findings.some((x) => /23 days/.test(x.text) && /Shutting down does not count/.test(x.text) && /Fast Startup/.test(x.text)));
  assert.match(d.steps[0], /Use Restart, not Shut down/);
  // A Mac that has been up three weeks is normal.
  assert.equal(code(healthy({ platform: "darwin", uptimeSec: 23 * 86400 })), "healthy");
  assert.equal(code(healthy({ platform: "darwin", uptimeSec: 45 * 86400 })), "restart_overdue");
  assert.equal(LIMITS.uptimeDays.win32, 14);
});

test("many startup programs, a worn battery, a drive health warning", () => {
  const s = diagnose(healthy({ startup: { count: 14, readable: true } }));
  assert.equal(s.verdict.code, "startup_many");
  assert.match(s.steps[0], /what starts with the computer/);
  const b = diagnose(healthy({ battery: { present: true, healthPct: 64, cycles: 900 } }));
  assert.equal(b.verdict.code, "warning_battery");
  assert.ok(b.findings.some((x) => /64% of what it did when new \(900 charge cycles\)/.test(x.text)));
  assert.equal(code(healthy({ battery: { present: true, healthPct: 88, condition: "Service Recommended" } })), "warning_battery");
  assert.equal(code(healthy({ drive: { ...healthy().drive, health: "warn" } })), "warning_drive");
  assert.equal(code(healthy({ battery: { present: false } })), "healthy");
});

test("lesser findings still get their advice under a bigger verdict", () => {
  const d = diagnose(healthy({ drive: { ...healthy().drive, free: 2 * GB, kind: "hdd" }, restart: { pending: true }, power: { saver: true }, startup: { count: 20 } }));
  assert.equal(d.verdict.code, "disk_full");
  const all = d.steps.join(" | ");
  assert.match(all, /Restart the computer/);
  assert.match(all, /Energy saver off/);
  assert.match(all, /SSD/);
  assert.match(all, /what starts with the computer/);
});

test("missing readings are said, not guessed", () => {
  const d = diagnose({ platform: "linux", cores: 4, cpu: { usePct: null }, apps: [], memory: null, drive: {}, restart: { pending: null }, battery: { present: false }, power: {}, thermal: {}, startup: { count: null }, incomplete: true });
  assert.equal(d.verdict.code, "healthy");
  assert.ok(d.findings.some((x) => /could not read how much memory/.test(x.text)));
  assert.ok(d.findings.some((x) => /could not read the free space/.test(x.text)));
  assert.ok(d.findings.some((x) => /less complete than usual/.test(x.text)));
});

test("programs are grouped into apps a person would recognize", () => {
  assert.equal(macAppName("/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)"), "Google Chrome");
  assert.equal(macAppName("/Library/Developer/CoreSimulator/Volumes/iOS_1/Library/x/usr/libexec/routined"), "iOS Simulator");
  assert.equal(macAppName("sshd-session: someone [postauth]"), "sshd-session", "a name a process gave itself never carries a user name along");
  const mac = groupApps("darwin", parsePs(fx("mac-ps.txt")).map((p) => ({ name: p.name, cpu: p.cpu, mem: p.mem })), 10);
  const by = (n) => mac.find((a) => a.name === n);
  assert.equal(by("Google Chrome").count, 3);
  assert.equal(by("Claude").count, 2);
  assert.equal(by("Spotlight (indexing files)").count, 2);
  assert.equal(by("Spotlight (indexing files)").kind, "index");
  assert.equal(by("Moving wallpaper or screen saver").cpuPct, 1.5);
  assert.equal(by("macOS itself (kernel_task)").kind, "heat");
  assert.ok(by("macOS background services").count >= 3, "launchd, opendirectoryd, ControlCenter");
  assert.ok(by("Mail"), "an Apple app keeps its own name");
  assert.ok(!mac.some((a) => /someone/.test(a.name)));

  const win = groupApps("win32", JSON.parse(fx("win-computer.json")).procs.map((p) => ({ name: p.n, cpu: p.c, mem: p.m })), 8);
  const w = (n) => win.find((a) => a.name === n);
  assert.equal(w("Google Chrome").count, 5);
  assert.equal(w("Windows Security (virus scan)").count, 2);
  assert.equal(w("Windows background services").count, 16);
  assert.equal(w("Windows system information service").kind, "self");
  assert.ok(w("CaféNotes"), "an unknown program keeps its own name, accents included");
  assert.equal(topBy(win, "memBytes", 1)[0].name, "Google Chrome");

  assert.equal(identify("linux", { name: "kworker/3:1-events", kernel: true }).name, "The Linux kernel");
  assert.equal(identify("linux", { name: "firefox" }).kind, "browser");
  assert.equal(identify("linux", { name: "claude.exe" }).name, "Claude");
  assert.equal(identify("linux", { name: "systemd-journal" }).name, "System background services");
  assert.equal(identify("win32", { name: "System Idle Process" }).kind, "self", "idle time is never counted as a program");
  const idle = groupApps("win32", [{ name: "Idle", cpu: 780, mem: 0 }, { name: "chrome", cpu: 8, mem: GB }], 8);
  assert.equal(diagnose(healthy({ apps: idle })).verdict.code, "healthy");
});

test("Windows facts from the script's JSON (real shape from a Windows 11 laptop)", () => {
  const f = normalizeWinComputer(JSON.parse(fx("win-computer.json")), "C:");
  assert.equal(f.osName, "Windows 11 Pro");
  assert.equal(Math.round(f.memory.total / GB), 16);
  assert.equal(f.memory.commitPct, 49.8);
  assert.equal(f.drive.kind, "ssd");
  assert.equal(f.drive.health, "ok");
  assert.equal(f.drive.busyPct, 3);
  assert.deepEqual(f.restart, { pending: false, fastStartup: true });
  assert.deepEqual(f.battery, { present: true, healthPct: null, cycles: 106, percent: 58, onBattery: false, condition: null }, "this laptop does not report its design capacity");
  assert.deepEqual(f.power, { saver: false, efficiencyMode: false });
  assert.equal(f.procs.length, 37);
  // A drive that predicts its own failure, a spinning disk, and energy saver on.
  const bad = normalizeWinComputer({ os: { caption: "Microsoft Windows 10 Home", totalKb: 8000000, freeKb: 500000, commitLimitKb: 10000000, commitFreeKb: 300000 }, disks: { id: "0", media: 3, health: 0, bus: 11 }, drives: { index: 0, status: "Pred Fail" }, sysDisk: 0, battery: { present: false }, energySaver: "On", restartUpdate: true, restartServicing: false, fastStartup: 0, procs: null }, "C:");
  assert.equal(bad.drive.kind, "hdd");
  assert.equal(bad.drive.health, "failing");
  assert.equal(bad.power.saver, true);
  assert.equal(bad.restart.pending, true);
  assert.equal(bad.memory.commitPct, 97);
  assert.deepEqual(bad.procs, []);
  assert.equal(normalizeWinComputer(null), null);
});

test("when Windows refuses WMI: memory from Windows itself, and a plain note instead of a guess", () => {
  // Real case (12-02): a non-admin network sign-in got "Access denied" for every WMI question.
  const f = normalizeWinComputer({ wmi: false, os: null, disks: null, drives: null, procs: null, restartUpdate: false, restartServicing: false, fastStartup: 1, battery: null, power: null, energySaver: null }, "C:");
  assert.equal(f.wmiRefused, true);
  assert.equal(f.memory, null, "the script had no memory reading");
  assert.deepEqual(f.restart, { pending: false, fastStartup: true }, "the readings that need no WMI survive");
  assert.deepEqual(winMemoryFallback(16 * GB, 6 * GB), { total: 16 * GB, available: 6 * GB, swapTotal: null, swapUsed: null, waitPct: null, pressure: null, commitPct: null });
  const d = diagnose(healthy({ memory: winMemoryFallback(16 * GB, 6 * GB), wmiRefused: true, incomplete: true }));
  const text = d.findings.map((x) => x.text).join(" | ");
  assert.match(text, /Memory is fine: 6 GB of 16 GB is available/);
  assert.match(text, /Windows did not answer some of my questions \(its management service, WMI/);
  assert.ok(!/Some readings were not available/.test(text), "one note, not two");
  assert.equal(normalizeWinComputer(JSON.parse(fx("win-computer.json")), "C:").wmiRefused, false, "older output without the field");
});

test("every WMI question in the Windows scripts is skipped when WMI does not answer", () => {
  for (const name of ["computer", "safety"]) {
    const src = fs.readFileSync(new URL(`../src/win/${name}.ps1`, import.meta.url), "utf8").replace(/\r\n/g, "\n"); // Windows checkouts have CRLF
    assert.match(src, /\$cim = \$true\ntry \{ \$null = Get-CimInstance -ClassName Win32_OperatingSystem -Property Caption \} catch \{ \$cim = \$false \}/);
    // Split into top-level statements and check each one that asks WMI.
    const statements = [];
    let depth = 0, cur = "";
    for (const line of src.split("\n")) {
      cur += line + "\n";
      depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      if (depth === 0) { if (cur.trim()) statements.push(cur.trim()); cur = ""; }
    }
    const asking = statements.filter((st) => /Get-CimInstance/.test(st) && !st.startsWith("#"));
    assert.ok(asking.length >= 7, `${name}: found ${asking.length}`);
    for (const st of asking) {
      const ok = st.startsWith("CimStep ") || st.startsWith("if ($cim)") || st.startsWith("try { $null = Get-CimInstance -ClassName Win32_OperatingSystem");
      assert.ok(ok, `${name}.ps1: a WMI question outside CimStep: ${st.slice(0, 80)}`);
    }
  }
});

test("sizes are shown the way each system shows them", () => {
  assert.equal(memSize(16 * GB), "16 GB");
  assert.equal(memSize(540 * 1024 ** 2), "540 MB");
  assert.equal(diskSize(494384795648, "darwin"), "494 GB", "Finder counts in thousands");
  assert.equal(diskSize(97182347264, "darwin"), "97.2 GB");
  assert.equal(diskSize(510536970240, "win32"), "475 GB", "Explorer counts in 1024s");
  assert.equal(diskSize(null, "linux"), "?");
});

test("the report reads in plain words and carries no names of people or computers", () => {
  const text = renderComputer(healthy());
  assert.match(text, /^Computer Vitals: computer check \(Windows 11 Home, 16 GB memory; took 5 s\)/);
  assert.match(text, /Verdict: Nothing on this computer explains slowness right now\./);
  assert.match(text, /\[ok\]      Memory is fine: 9 GB of 16 GB is available\./);
  assert.match(text, /Measurements \(/);
  assert.match(text, /Most memory: Google Chrome 1\.2 GB in 14 processes/);
  assert.match(text, /Nothing was changed\.$/);
  assert.ok(!text.includes("—"), "no em dashes");
});
