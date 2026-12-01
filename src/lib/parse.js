// Readers for the text that Linux and macOS programs and files print. Pure functions, tested
// against recorded output in test/fixtures. (Windows facts arrive as JSON; see win.js.)

const num = (s) => {
  const n = Number(String(s).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

// ---------- Linux ---------------------------------------------------------------------------

/** /proc/meminfo -> bytes. */
export function parseMeminfo(text) {
  const kb = {};
  for (const line of String(text || "").split("\n")) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (m) kb[m[1]] = Number(m[2]);
  }
  if (!kb.MemTotal) return null;
  const available = kb.MemAvailable ?? (kb.MemFree || 0) + (kb.Buffers || 0) + (kb.Cached || 0);
  return { total: kb.MemTotal * 1024, available: available * 1024, swapTotal: (kb.SwapTotal || 0) * 1024, swapFree: (kb.SwapFree || 0) * 1024 };
}

/** /proc/pressure/memory -> share of the last 10 seconds in which programs waited for memory. */
export function parsePressure(text) {
  const some = /^some\s+avg10=([\d.]+)/m.exec(String(text || ""));
  const full = /^full\s+avg10=([\d.]+)/m.exec(String(text || ""));
  if (!some) return null;
  return { some10: Number(some[1]), full10: full ? Number(full[1]) : null };
}

/** One /proc/<pid>/stat line -> program name, processor time used so far (in clock ticks), kernel thread or not. */
export function parseProcStat(text) {
  const s = String(text || "");
  const open = s.indexOf("(");
  const close = s.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const rest = s.slice(close + 2).trim().split(/\s+/);
  if (rest.length < 13) return null;
  const ticks = Number(rest[11]) + Number(rest[12]);
  if (!Number.isFinite(ticks)) return null;
  return { name: s.slice(open + 1, close), ticks, kernel: (Number(rest[6]) & 0x00200000) !== 0 };
}

/** /proc/<pid>/status -> memory this process holds for itself, in bytes. */
export function parseStatusMemory(text) {
  const s = String(text || "");
  const anon = /^RssAnon:\s+(\d+)\s*kB/m.exec(s);
  if (anon) return Number(anon[1]) * 1024;
  const rss = /^VmRSS:\s+(\d+)\s*kB/m.exec(s);
  return rss ? Number(rss[1]) * 1024 : 0;
}

/** /proc/diskstats -> Map(device name -> milliseconds spent doing input/output). */
export function parseDiskstats(text) {
  const out = new Map();
  for (const line of String(text || "").split("\n")) {
    const p = line.trim().split(/\s+/);
    if (p.length >= 13 && Number.isFinite(Number(p[12]))) out.set(p[2], Number(p[12]));
  }
  return out;
}

const unescapeMount = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

/** /proc/self/mountinfo -> [{ majmin, mount, fstype, source }]. */
export function parseMountinfo(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    const i = line.indexOf(" - ");
    if (i < 0) continue;
    const left = line.slice(0, i).split(" ");
    const right = line.slice(i + 3).split(" ");
    if (left.length < 5 || right.length < 2) continue;
    out.push({ majmin: left[2], mount: unescapeMount(left[4]), fstype: right[0], source: unescapeMount(right[1]) });
  }
  return out;
}

/** The mounted filesystem a path lives on (the longest mount point that is a prefix of it). */
export function mountFor(mounts, p) {
  let best = null;
  for (const m of mounts || []) {
    const hit = m.mount === "/" || p === m.mount || p.startsWith(m.mount.endsWith("/") ? m.mount : `${m.mount}/`);
    if (hit && (!best || m.mount.length >= best.mount.length)) best = m;
  }
  return best;
}

/** /etc/os-release -> { ID, VERSION_ID, PRETTY_NAME, ... }. */
export function parseOsRelease(text) {
  const out = {};
  for (const line of String(text || "").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

/**
 * A row of the distribution's own release table (/usr/share/distro-info/*.csv) for this version.
 * Returns { eol, eolEsm } as YYYY-MM-DD strings (or null), or null when the version is not listed.
 */
export function parseDistroCsv(text, versionId) {
  const lines = String(text || "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2 || !versionId) return null;
  const head = lines[0].split(",");
  const col = (name) => head.indexOf(name);
  for (const line of lines.slice(1)) {
    const c = line.split(",");
    const version = (c[col("version")] || "").replace(/\s*LTS$/, "");
    if (version !== String(versionId)) continue;
    const pick = (name) => (col(name) >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(c[col(name)] || "") ? c[col(name)] : null);
    return { eol: pick("eol"), eolEsm: pick("eol-esm") || pick("eol-lts") };
  }
  return null;
}

/** An autostart .desktop file -> { name, enabled }. */
export function parseDesktopEntry(text) {
  let inEntry = false;
  let name = null;
  let enabled = true;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inEntry = line === "[Desktop Entry]";
      continue;
    }
    if (!inEntry) continue;
    const m = /^([A-Za-z0-9-]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] === "Name" && !name) name = m[2];
    if (m[1] === "Hidden" && /^true$/i.test(m[2])) enabled = false;
    if (m[1] === "X-GNOME-Autostart-enabled" && /^false$/i.test(m[2])) enabled = false;
  }
  return { name, enabled };
}

/** Ubuntu's /var/lib/update-notifier/updates-available -> { updates, security }. */
export function parseUpdatesAvailable(text) {
  const s = String(text || "");
  const u = /(\d+) updates? can be applied immediately/.exec(s);
  if (!u) return null;
  const sec = /(\d+) of these updates? (?:is a|are) standard security updates?/.exec(s);
  return { updates: Number(u[1]), security: sec ? Number(sec[1]) : 0 };
}

/**
 * /proc/net/tcp or /proc/net/tcp6 -> ports this computer accepts connections on from other
 * devices (programs that only listen to the computer itself are left out).
 */
export function parseListening(text) {
  const ports = new Set();
  for (const line of String(text || "").split("\n").slice(1)) {
    const p = line.trim().split(/\s+/);
    if (p.length < 4 || p[3] !== "0A") continue;
    const [addr, port] = p[1].split(":");
    // Addresses are printed as hex words: 127.x.x.x ends in 7F, ::1 is all zeros and a final 01000000.
    const loopback = addr.length === 8 ? /7F$/i.test(addr) : addr === "00000000000000000000000001000000" || /^0{16}FFFF0000[0-9A-F]{6}7F$/i.test(addr);
    if (!loopback) ports.add(parseInt(port, 16));
  }
  return ports;
}

// ---------- macOS ---------------------------------------------------------------------------

/** `ps -axo pid=,pcpu=,rss=,comm=` -> [{ pid, cpu, mem, name }]; cpu is % of one core, mem in bytes. */
export function parsePs(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    const m = /^\s*(\d+)\s+([\d.,]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out.push({ pid: Number(m[1]), cpu: num(m[2]) ?? 0, mem: Number(m[3]) * 1024, name: m[4] });
  }
  return out;
}

const sizeToBytes = (value, unit) => Number(value) * ({ K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }[unit.toUpperCase()] || 1);

/** `sysctl kern.memorystatus_vm_pressure_level kern.memorystatus_level vm.swapusage`. */
export function parseMacMemory(text) {
  const s = String(text || "");
  const level = /kern\.memorystatus_vm_pressure_level:\s*(\d+)/.exec(s);
  const free = /kern\.memorystatus_level:\s*(\d+)/.exec(s);
  const total = /vm\.swapusage:.*?total\s*=\s*([\d.]+)([KMGT])/.exec(s);
  const used = /vm\.swapusage:.*?used\s*=\s*([\d.]+)([KMGT])/.exec(s);
  return {
    pressureLevel: level ? Number(level[1]) : null,
    freePct: free ? Number(free[1]) : null,
    swapTotal: total ? sizeToBytes(total[1], total[2]) : null,
    swapUsed: used ? sizeToBytes(used[1], used[2]) : null,
  };
}

/** `pmset -g` -> is Low Power Mode on? (null when this Mac has no such setting) */
export function parsePmset(text) {
  const m = /^\s*lowpowermode\s+(\d)/m.exec(String(text || ""));
  return { lowPower: m ? m[1] === "1" : null };
}

/** `pmset -g therm` -> the speed limit macOS has put on the processor because of heat (100 = none). */
export function parsePmsetTherm(text) {
  const m = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(String(text || ""));
  return { speedLimit: m ? Number(m[1]) : null };
}

/** `diskutil info /` -> drive type and its own health report. */
export function parseDiskutil(text) {
  const s = String(text || "");
  const solid = /^\s*Solid State:\s*(Yes|No)/im.exec(s);
  const smart = /^\s*SMART Status:\s*(.+?)\s*$/im.exec(s);
  let health = null;
  if (smart) health = /verified/i.test(smart[1]) ? "ok" : /fail/i.test(smart[1]) ? "failing" : null;
  return { solidState: solid ? /yes/i.test(solid[1]) : null, health };
}

/** `system_profiler -json SPPowerDataType` -> battery facts. Serial numbers in it are never read. */
export function parseSpPower(json) {
  let data;
  try {
    data = typeof json === "string" ? JSON.parse(json) : json;
  } catch {
    return { present: false };
  }
  const items = data?.SPPowerDataType || [];
  const batt = items.find((x) => x._name === "spbattery_information");
  if (!batt) return { present: false };
  const health = batt.sppower_battery_health_info || {};
  const charge = batt.sppower_battery_charge_info || {};
  const cap = /(\d+)/.exec(String(health.sppower_battery_health_maximum_capacity || ""));
  const power = items.find((x) => x._name === "sppower_information") || {};
  const source = Object.values(power).find((v) => v && typeof v === "object" && v["Current Power Source"] === "TRUE");
  return {
    present: true,
    cycles: Number.isFinite(health.sppower_battery_cycle_count) ? health.sppower_battery_cycle_count : null,
    condition: health.sppower_battery_health || null,
    healthPct: cap ? Number(cap[1]) : null,
    percent: Number.isFinite(charge.sppower_battery_state_of_charge) ? charge.sppower_battery_state_of_charge : null,
    onBattery: power["Battery Power"]?.["Current Power Source"] === "TRUE" ? true : power["AC Power"]?.["Current Power Source"] === "TRUE" ? false : null,
    lowPower: source && "LowPowerMode" in source ? source.LowPowerMode === "Yes" : null,
  };
}

/** `defaults read /Library/Preferences/com.apple.SoftwareUpdate` -> update settings and what is waiting. */
export function parseSoftwareUpdate(text) {
  const s = String(text || "");
  if (!/[{]/.test(s)) return null;
  const flag = (key) => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(\\d+);`, "m").exec(s);
    return m ? m[1] !== "0" : null;
  };
  const block = /RecommendedUpdates\s*=\s*\(([\s\S]*?)\n\s*\);/.exec(s);
  const pending = block ? [...block[1].matchAll(/"Display Name"\s*=\s*"?([^";]+)"?;/g)].map((m) => m[1].trim()) : [];
  const installs = /InstallDateDictionary\s*=\s*\{([\s\S]*?)\}/.exec(s);
  let lastInstall = null;
  if (installs) {
    for (const m of installs[1].matchAll(/"(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2} [+-]\d{4}"/g)) if (!lastInstall || m[1] > lastInstall) lastInstall = m[1];
  }
  return {
    autoCheck: flag("AutomaticCheckEnabled"),
    autoDownload: flag("AutomaticDownload"),
    autoInstallOS: flag("AutomaticallyInstallMacOSUpdates"),
    criticalInstall: flag("CriticalUpdateInstall"),
    pending,
    lastInstall,
  };
}

/** /Library/Receipts/InstallHistory.plist -> date (YYYY-MM-DD) of the newest macOS system update. */
export function parseInstallHistory(xml) {
  let last = null;
  for (const m of String(xml || "").matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
    const name = /<key>displayName<\/key>\s*<string>([^<]*)<\/string>/.exec(m[1]);
    const date = /<key>date<\/key>\s*<date>(\d{4}-\d{2}-\d{2})T/.exec(m[1]);
    if (name && date && /^macOS\b/.test(name[1]) && (!last || date[1] > last)) last = date[1];
  }
  return last;
}

export const parseFileVault = (text) => (/FileVault is On/i.test(text || "") ? true : /FileVault is Off/i.test(text || "") ? false : null);

/** `socketfilterfw --getglobalstate`: State = 0 is off, 1 is on, 2 is on and blocking everything incoming. */
export function parseMacFirewall(text) {
  const m = /State\s*=\s*(\d)/.exec(String(text || ""));
  if (m) return m[1] !== "0";
  return /Firewall is enabled/i.test(text || "") ? true : /Firewall is disabled/i.test(text || "") ? false : null;
}

export const parseGatekeeper = (text) => (/assessments enabled/i.test(text || "") ? true : /assessments disabled/i.test(text || "") ? false : null);
export const parseSip = (text) => (/status:\s*enabled/i.test(text || "") ? true : /status:\s*disabled/i.test(text || "") ? false : null);

/** `sysadminctl -screenLock status` (it prints to the error stream, with a timestamp in front). */
export function parseScreenLock(text) {
  const s = String(text || "");
  if (/screenLock is off/i.test(s)) return { on: false, delaySec: null };
  if (/screenLock delay is immediate/i.test(s)) return { on: true, delaySec: 0 };
  const m = /screenLock delay is (\d+) seconds/i.exec(s);
  if (m) return { on: true, delaySec: Number(m[1]) };
  return { on: null, delaySec: null };
}

/** `tmutil destinationinfo` -> is a Time Machine backup drive set up? */
export function parseTimeMachine(text) {
  const s = String(text || "");
  if (/No destinations configured/i.test(s)) return { configured: false };
  if (/^\s*(Name|Kind|ID)\s*:/m.test(s)) return { configured: true };
  return { configured: null };
}

// ---------- Linux power ----------------------------------------------------------------------

/** Battery wear from the numbers under /sys/class/power_supply/BAT*. values: { name: text }. */
export function parseLinuxBattery(values) {
  const n = (k) => {
    const v = Number(String(values?.[k] ?? "").trim());
    return Number.isFinite(v) && String(values?.[k] ?? "").trim() !== "" ? v : null;
  };
  const full = n("energy_full") ?? n("charge_full");
  const design = n("energy_full_design") ?? n("charge_full_design");
  const status = String(values?.status ?? "").trim();
  return {
    present: true,
    healthPct: full && design ? Math.min(100, Math.round((full / design) * 100)) : null,
    cycles: n("cycle_count") || null,
    percent: n("capacity"),
    onBattery: status ? /^Discharging$/i.test(status) : null,
    condition: null,
  };
}
