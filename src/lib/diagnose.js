// Turns the gathered facts into a verdict a non-technical person can act on. Pure: facts in,
// { verdict, findings, steps } out, so every rule can be tested with made-up facts.
import { isTemporary, topBy } from "./apps.js";
import { memSize, diskSize } from "./units.js";

const GB = 1024 ** 3;

export const LIMITS = {
  disk: { problemFreeGb: 5, problemPct: 5, problemPctBelowGb: 20, warnFreeGb: 15, warnPct: 10, warnPctBelowGb: 50 },
  memory: { outAvailPct: 5, tightAvailPct: 15, commitOutPct: 95, commitTightPct: 85, waitOutPct: 10, macSwapShareOut: 0.5 },
  cpu: { busyPct: 85, appSharePct: 50, oneCorePct: 90, mentionPct: 15 },
  diskBusyPct: 90,
  uptimeDays: { win32: 14, darwin: 30, linux: 60 },
  startupMany: { win32: 10, darwin: 15, linux: 10 },
  batteryWornPct: 80,
};

const QUIT = {
  win32: "To close a program that is stuck: press Ctrl+Shift+Esc, pick it in the list and choose End task.",
  darwin: "To close an app that is stuck: press Option+Command+Esc, pick it and choose Force Quit.",
  linux: "To close a program that is stuck: open System Monitor, pick it and choose End Process.",
};
const RESTART = {
  win32: "Restart the computer: Start > Power > Restart. Use Restart, not Shut down: on Windows only Restart gives a completely fresh start.",
  darwin: "Restart the Mac: Apple menu > Restart.",
  linux: "Restart the computer.",
};
const LOW_POWER_OFF = {
  win32: "When you need full speed, turn Energy saver off: Settings > System > Power & battery.",
  darwin: "When you need full speed, turn Low Power Mode off: System Settings > Battery.",
  linux: "When you need full speed, switch the power mode to Balanced or Performance in Settings > Power.",
};

const STEP = {
  backupNow: "Copy your important files to another drive or to cloud storage today, before doing anything else.",
  replaceDrive: "Have the drive replaced. A repair shop can do this and move your files and programs across.",
  freeSpace: "Free up space on the system drive. Ask me what is using your disk space and I will show where it went.",
  emptyTrash: "Empty the Trash or Recycle Bin, and clear out your Downloads folder.",
  closeApps: "Close programs you are not using.",
  tabs: "Close web browser tabs you are not using. Each one uses memory.",
  moreMemory: "If this happens often with only a few things open, this computer needs more memory for the way you use it. A repair shop can say whether more can be added; on many thin laptops and recent Macs it cannot.",
  wait: "Give it time. This kind of work finishes by itself; the computer speeds up again afterwards.",
  again: "If the computer is only slow some of the time, run this check again while it is slow.",
  cool: "Let it cool: put it on a hard, flat surface (not a bed or sofa), make sure the air vents are not blocked, and close heavy programs.",
  dust: "If it overheats often, the vents and fan are probably full of dust. A repair shop can clean them.",
  ssd: "Replace the hard drive with a solid-state drive (SSD). It is the biggest single speed-up for a computer like this, and a repair shop can copy everything across.",
  startup: "Ask me to check what starts with the computer, and turn off the ones you do not need.",
  net: "If it is web pages, video or downloads that are slow, the cause may be the internet connection and not this computer. Home Net Doctor, a companion tool, checks that.",
  battery: "A worn battery mostly means less time away from the charger. If that bothers you, the battery can be replaced.",
  diskBusy: "If the disk is busy like this all the time, check for a backup, sync or antivirus program that never finishes.",
};

export function memoryState(m, platform) {
  if (!m || !m.total) return null;
  const availPct = m.available === null || m.available === undefined ? null : (100 * m.available) / m.total;
  const L = LIMITS.memory;
  if (platform === "darwin" && m.pressure) {
    // macOS judges this itself. "short" is its warning zone with a lot already pushed out to the disk.
    const swapShare = m.swapUsed ? m.swapUsed / m.total : 0;
    if (m.pressure === "critical") return "out";
    if (m.pressure === "warn") return swapShare >= L.macSwapShareOut ? "short" : "tight";
    return "ok";
  }
  if (m.waitPct !== null && m.waitPct !== undefined && m.waitPct >= L.waitOutPct) return "out";
  if (m.commitPct !== null && m.commitPct !== undefined && m.commitPct >= L.commitOutPct) return "out";
  if (availPct !== null && availPct < L.outAvailPct) return "out";
  if ((m.commitPct !== null && m.commitPct !== undefined && m.commitPct >= L.commitTightPct) || (availPct !== null && availPct < L.tightAvailPct)) return "tight";
  return availPct === null ? null : "ok";
}

export function diskState(d) {
  if (!d || !Number.isFinite(d.total) || !Number.isFinite(d.free) || d.total <= 0) return null;
  const freeGb = d.free / GB;
  const pct = (100 * d.free) / d.total;
  const L = LIMITS.disk;
  if (freeGb < L.problemFreeGb || (pct < L.problemPct && freeGb < L.problemPctBelowGb)) return "full";
  if (freeGb < L.warnFreeGb || (pct < L.warnPct && freeGb < L.warnPctBelowGb)) return "low";
  return "ok";
}

const days = (sec) => Math.floor(sec / 86400);
const procs = (a) => (a.count > 1 ? `, in ${a.count} processes` : "");
export const pct = (x) => (x === null || x === undefined ? "?" : x > 0 && x < 1 ? "under 1%" : `${Math.round(x)}%`);

export function diagnose(f) {
  const findings = [];
  const add = (level, area, text) => findings.push({ level, area, text });
  const steps = [];
  const step = (...texts) => texts.forEach((t) => t && !steps.includes(t) && steps.push(t));
  const p = f.platform;

  const apps = (f.apps || []).filter((a) => a.kind !== "self");
  const byCpu = topBy(apps, "cpuPct", 5);
  const top = byCpu[0] || null;
  const use = f.cpu?.usePct ?? null;
  const cores = f.cores || 1;

  // ---- processor ----
  const hog = top && top.cpuPct >= LIMITS.cpu.appSharePct ? top : null;
  const oneCore = !hog && top && cores >= 4 && top.corePct >= LIMITS.cpu.oneCorePct ? top : null;
  const flatOut = use !== null && use >= LIMITS.cpu.busyPct;
  if (flatOut) add("problem", "cpu", `The processor is flat out: ${pct(use)} busy during the check.`);
  else if (use !== null && use >= 50) add("note", "cpu", `The processor is fairly busy: ${pct(use)} during the check.`);
  else if (use !== null) add("ok", "cpu", `The processor has plenty to spare: ${pct(use)} busy during the check.`);
  for (const a of byCpu) {
    if (a === oneCore) {
      // A core's worth of work is normal for a video call, a game or an export, so this is only a note.
      add("note", "cpu", `${a.name} is using about one whole processor core${procs(a)}.${a.note ? ` ${a.note}` : " That is normal while it is doing real work, such as a video call, a game or an export. If it does this while you are not using it, quit it and open it again."}`);
      continue;
    }
    if (a.cpuPct < LIMITS.cpu.mentionPct) continue;
    add(a === hog ? "problem" : "note", "cpu", `${a.name} is using ${pct(a.cpuPct)} of the processor${procs(a)}.${a.note ? ` ${a.note}` : ""}`);
  }

  // ---- heat ----
  const limit = f.thermal?.speedLimit;
  const kernelTask = apps.find((a) => a.kind === "heat" && a.corePct >= 80);
  const hot = (limit !== null && limit !== undefined && limit < 100) || f.thermal?.throttledNow === true || Boolean(kernelTask);
  if (hot) {
    add("problem", "heat", `The computer is hot and is holding its processor back to cool down${limit !== null && limit !== undefined && limit < 100 ? ` (speed limited to ${limit}%)` : ""}.`);
  }

  // ---- memory ----
  const m = f.memory;
  const mem = memoryState(m, p);
  // Only things a person can close are named as memory users to act on; system parts never are.
  const closable = (a) => ["app", "browser", "vm", "sync"].includes(a.kind);
  const memTop = topBy(apps.filter(closable), "memBytes", 3).filter((a) => a.memBytes >= 0.3 * GB);
  const memTopText = memTop.length ? ` The biggest users you could close: ${memTop.map((a) => `${a.name} ${memSize(a.memBytes)}`).join("; ")}.` : "";
  const short = mem === "out" || mem === "short";
  if (m?.total && p === "darwin" && m.pressure) {
    const swapText = m.swapUsed >= 1 * GB ? ` and has moved ${memSize(m.swapUsed)} of work out to the disk to cope` : "";
    if (mem === "out") add("problem", "memory", `Memory is full: macOS reports its memory pressure as critical (red in Activity Monitor)${swapText}. Fetching that work back from the disk is what makes everything slow.${memTopText}`);
    else if (mem === "short") add("problem", "memory", `Memory is short: macOS reports memory pressure in its warning zone (yellow in Activity Monitor)${swapText}. Fetching that work back from the disk is what makes switching between apps slow.${memTopText}`);
    else if (mem === "tight") add("warning", "memory", `Memory is getting tight: macOS reports memory pressure in its warning zone (yellow in Activity Monitor). Opening more will start to slow things down.${memTopText}`);
    else add("ok", "memory", `Memory is fine: macOS reports normal memory pressure (${memSize(m.total)} installed).`);
  } else if (m?.total) {
    const freeText = m.available === null || m.available === undefined ? "" : `${memSize(m.available)} of ${memSize(m.total)} is available`;
    const swapText = p === "linux" && m.swapUsed >= 1 * GB ? ` ${memSize(m.swapUsed)} of work has been moved out to the disk (swap).` : "";
    if (mem === "out") add("problem", "memory", `Memory is full${freeText ? `: only ${freeText}` : ""}.${swapText} When memory runs out, the computer uses the disk as overflow, which is far slower.${memTopText}`);
    else if (mem === "tight") add("warning", "memory", `Memory is nearly full${freeText ? `: ${freeText}` : ""}.${swapText} Opening more will start to slow things down.${memTopText}`);
    else if (mem === "ok") add("ok", "memory", `Memory is fine${freeText ? `: ${freeText}` : ""}.`);
  } else add("note", "memory", "I could not read how much memory is in use.");

  // ---- system drive ----
  const d = f.drive || {};
  const disk = diskState(d);
  if (d.health === "failing") add("problem", "drive", "The system drive reports that it is failing. It can stop working without further warning, and files on it can be lost.");
  else if (d.health === "warn") add("warning", "drive", "The system drive reports a health warning. It may be starting to fail.");
  if (disk) {
    const pctFull = Math.round(100 * (1 - d.free / d.total));
    const text = `${diskSize(d.free, p)} free of ${diskSize(d.total, p)} on the system drive (${pctFull}% full)`;
    if (disk === "full") add("problem", "disk", `The system drive is almost full: ${text}. The system needs free space to work; without it everything slows down and updates fail.`);
    else if (disk === "low") add("warning", "disk", `The system drive is getting full: ${text}.`);
    else add("ok", "disk", `There is enough free space: ${text}.`);
  } else add("note", "disk", "I could not read the free space on the system drive.");
  const isHdd = d.kind === "hdd" && !d.virtual;
  if (isHdd) add("warning", "drive", "This computer runs from a spinning hard drive. Those are far slower than the solid-state drives (SSDs) in computers today, and are the most common reason an older computer feels slow at everything.");
  // In a virtual machine the "drive" is a file the host provides, so its type and health say nothing.
  else if (!d.virtual && d.kind === "ssd" && d.health !== "failing" && d.health !== "warn") add("ok", "drive", `The system drive is a solid-state drive (SSD)${d.health === "ok" ? " and reports good health" : ""}.`);
  else if (!d.virtual && d.health === "ok") add("ok", "drive", "The system drive reports good health.");
  if (d.virtual) add("note", "drive", "This is a virtual machine, so the drive type, drive health and temperature cannot be read from inside it.");
  const diskBusy = d.busyPct !== null && d.busyPct !== undefined && d.busyPct >= LIMITS.diskBusyPct;
  if (diskBusy) add("problem", "diskbusy", `The disk was working flat out during the check (${Math.round(d.busyPct)}% busy). While that goes on, everything that needs the disk has to wait.`);

  // ---- power ----
  const saver = f.power?.saver === true;
  if (saver) add("warning", "power", `${p === "darwin" ? "Low Power Mode" : p === "win32" ? "Energy saver (battery saver)" : "The low-power profile"} is on. It slows the computer on purpose to make the battery last longer.`);
  else if (f.power?.efficiencyMode) {
    add("note", "power", "The Windows power mode is set to \"Best power efficiency\", which trades some speed for battery life.");
  }

  // ---- restart ----
  const up = Number.isFinite(f.uptimeSec) ? days(f.uptimeSec) : null;
  const overdue = up !== null && up >= (LIMITS.uptimeDays[p] ?? 30);
  const pending = f.restart?.pending === true;
  if (pending) add("warning", "restart", "A restart is waiting to finish installing updates. Until it happens, the computer can be slow and is missing those fixes.");
  if (overdue) {
    add(
      p === "win32" ? "warning" : "note",
      "restart",
      `This computer has been running for ${up} days without a restart.${p === "win32" && f.restart?.fastStartup ? " Shutting down does not count on this PC: Windows only half-closes when you choose Shut down (a feature called Fast Startup), so problems carry over. Only Restart clears them." : " Small problems build up over time, and a restart clears them."}`,
    );
  } else if (up !== null && !pending) add("ok", "restart", up < 1 ? "It was restarted in the last day." : `It was last restarted ${up} day${up === 1 ? "" : "s"} ago.`);

  // ---- startup programs ----
  const sc = f.startup?.count;
  const many = sc !== null && sc !== undefined && sc >= (LIMITS.startupMany[p] ?? 10);
  const thing = p === "darwin" ? "background helper" : "program";
  if (many) add("warning", "startup", `${sc} ${thing}s that you could turn off start by themselves when you sign in. Each one makes start-up slower and keeps using memory all day.`);
  else if (sc !== null && sc !== undefined) add("ok", "startup", `${sc === 0 ? `No optional ${thing}s start` : sc === 1 ? `1 optional ${thing} starts` : `${sc} optional ${thing}s start`} by ${sc === 1 ? "itself" : "themselves"} at sign-in. That is a normal amount.`);

  // ---- battery ----
  const b = f.battery || {};
  const worn = b.present && ((b.healthPct !== null && b.healthPct !== undefined && b.healthPct < LIMITS.batteryWornPct) || /service|replace|poor/i.test(b.condition || ""));
  if (worn) add("warning", "battery", `The battery is worn${b.healthPct !== null && b.healthPct !== undefined ? `: it holds about ${b.healthPct}% of what it did when new` : ""}${b.cycles ? ` (${b.cycles} charge cycles)` : ""}.`);
  else if (b.present && b.healthPct !== null && b.healthPct !== undefined) add("ok", "battery", `The battery is in good shape: about ${b.healthPct}% of its original capacity${b.cycles ? `, ${b.cycles} charge cycles` : ""}.`);

  if (f.wmiRefused) add("note", "check", "Windows did not answer some of my questions (its management service, WMI, refused or is not working), so this check is less complete than usual. Restarting the computer usually fixes this.");
  else if (f.incomplete) add("note", "check", "Some readings were not available on this computer, so this check is less complete than usual.");

  // ---- the verdict: the first of these that applies ----
  let verdict;
  const name = (a) => a.name;
  if (d.health === "failing") {
    verdict = { code: "drive_failing", title: "The system drive says it is failing. Back up your files now." };
    step(STEP.backupNow, STEP.replaceDrive);
  } else if (disk === "full") {
    verdict = { code: "disk_full", title: `The system drive is almost full (${diskSize(d.free, p)} left). That alone makes a computer slow.` };
    step(STEP.emptyTrash, STEP.freeSpace);
  } else if (short) {
    verdict =
      mem === "out"
        ? { code: "memory_out", title: "The computer has run out of memory: more is open than it has room for." }
        : { code: "memory_short", title: "The computer is short on memory: more is open than fits, so it keeps moving work out to the disk and back." };
    if (memTop[0]) step(`Close what you are not using, starting with the biggest: ${memTop.map((a) => `${a.name}, ${memSize(a.memBytes)}`).join("; ")}.`);
    else step(STEP.closeApps);
    if (memTop.some((a) => a.kind === "browser")) step(STEP.tabs);
    step(RESTART[p], STEP.moreMemory);
  } else if (hog && hog.kind !== "heat" && isTemporary(hog.kind)) {
    verdict = { code: "background", title: `The computer is busy with background work right now: ${name(hog)}. This is temporary.` };
    step(STEP.wait, "Leaving the computer on and plugged in lets it finish sooner.", STEP.again);
  } else if (hog && hog.kind !== "heat") {
    verdict = { code: "runaway", title: `One program is using most of the processor: ${name(hog)} (${pct(hog.cpuPct)}).` };
    if (hog.kind === "system") step("This is part of the system, so do not try to end it.", RESTART[p]);
    else step(`If you are not using ${name(hog)} right now, quit it (save your work first).`, QUIT[p], `If ${name(hog)} does this every time, update it or reinstall it.`);
  } else if (hot) {
    verdict = { code: "heat", title: "The computer is overheating and has slowed itself down to cool off." };
    step(STEP.cool, STEP.dust);
  } else if (flatOut) {
    const names = byCpu.filter((a) => a.cpuPct >= 5).slice(0, 3).map(name);
    verdict = { code: "cpu_busy", title: `The processor is flat out, shared between several programs${names.length ? ` (${names.join(", ")})` : ""}.` };
    step(STEP.closeApps, STEP.again);
  } else if (diskBusy) {
    verdict = { code: "disk_busy", title: "The disk is working flat out, and everything else is waiting for it." };
    step("This is often an update, a virus scan or file indexing, and it passes. Give it 15 minutes, then run this check again.", STEP.diskBusy);
    if (isHdd) step(STEP.ssd);
  } else if (saver) {
    verdict = { code: "low_power", title: "A battery-saving mode is on, and it slows the computer on purpose." };
    step(LOW_POWER_OFF[p], "Plugging in the charger also helps.");
  } else if (isHdd) {
    verdict = { code: "hdd", title: "This computer runs from an old-style spinning hard drive. That is the main reason it feels slow." };
    step(STEP.ssd);
  } else if (pending) {
    verdict = { code: "restart_pending", title: "A restart is needed to finish installing updates." };
    step(RESTART[p]);
  } else if (overdue && p === "win32") {
    verdict = { code: "restart_overdue", title: `The computer has not had a real restart for ${up} days. A restart is the first thing to try.` };
    step(RESTART[p]);
  } else if (many) {
    verdict = { code: "startup_many", title: `${sc} ${thing}s start by themselves at sign-in. That slows start-up and uses memory all day.` };
    step(STEP.startup);
  } else if (d.health === "warn") {
    verdict = { code: "warning_drive", title: "Nothing explains slowness right now, but the system drive reports a health warning." };
    step(STEP.backupNow, "Have the drive checked by a repair shop.");
  } else if (disk === "low") {
    verdict = { code: "warning_disk", title: `Nothing is badly wrong, but the system drive is getting full (${diskSize(d.free, p)} left).` };
    step(STEP.freeSpace);
  } else if (mem === "tight") {
    verdict = { code: "warning_memory", title: "Nothing is badly wrong, but memory is nearly full." };
    if (memTop[0]) step(`If things feel slow, close what you are not using, starting with: ${memTop.map((a) => `${a.name}, ${memSize(a.memBytes)}`).join("; ")}.`);
    if (memTop.some((a) => a.kind === "browser")) step(STEP.tabs);
  } else if (overdue) {
    verdict = { code: "restart_overdue", title: `Nothing is clearly wrong. The computer has not been restarted for ${up} days, so a restart is worth trying.` };
    step(RESTART[p]);
  } else if (worn) {
    verdict = { code: "warning_battery", title: "Nothing on this computer explains slowness right now. The battery is worn, though." };
    step(STEP.battery);
  } else {
    verdict = { code: "healthy", title: "Nothing on this computer explains slowness right now." };
  }

  // Extra advice for the lesser things found along the way.
  if (verdict.code !== "disk_full" && disk === "low") step(STEP.freeSpace);
  if (verdict.code !== "restart_pending" && pending) step(RESTART[p]);
  if (!["restart_overdue", "restart_pending", "memory_out", "memory_short"].includes(verdict.code) && overdue && p === "win32") step(RESTART[p]);
  if (verdict.code !== "low_power" && saver) step(LOW_POWER_OFF[p]);
  if (f.power?.efficiencyMode && !saver) step("For more speed, change the power mode to Balanced: Settings > System > Power & battery > Power mode.");
  if (verdict.code !== "hdd" && isHdd && !diskBusy) step(STEP.ssd);
  if (verdict.code !== "startup_many" && many) step(STEP.startup);
  if (verdict.code !== "warning_battery" && worn) step(STEP.battery);
  if (d.health === "warn" && verdict.code !== "warning_drive") step(STEP.backupNow);
  if (["healthy", "warning_battery", "restart_overdue", "warning_disk", "startup_many"].includes(verdict.code)) step(STEP.net);
  if (!["background", "cpu_busy"].includes(verdict.code)) step(STEP.again);

  return { verdict, findings, steps, memory: mem, disk };
}
