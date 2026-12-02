// check_safety: "is my computer safe?" A check of settings: firewall, disk encryption, whether the
// system still gets updates, malware protection, login, backups, and remote-access doors.
// Read-only. It is not a virus scan: it never looks inside files.
import os from "node:os";
import fs from "node:fs";
import net from "node:net";

import { run, readText } from "./run.js";
import { runWinScript, arr } from "./win.js";
import {
  parseMountinfo,
  mountFor,
  parseOsRelease,
  parseDistroCsv,
  parseUpdatesAvailable,
  parseListening,
  parseSoftwareUpdate,
  parseInstallHistory,
  parseFileVault,
  parseMacFirewall,
  parseGatekeeper,
  parseSip,
  parseScreenLock,
  parseTimeMachine,
} from "./parse.js";
import { linuxDevice } from "./gather.js";
import { cleanText } from "./text.js";

const PLATFORM = process.platform;
export const SUPPORT = JSON.parse(fs.readFileSync(new URL("../data/os-support.json", import.meta.url), "utf8"));

const DAY = 86400000;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const daysSince = (date, today) => (date ? Math.floor((Date.parse(today) - Date.parse(date)) / DAY) : null);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2027-10-12" -> "October 2027" */
export const monthYear = (date) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(date || ""));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "an unknown date";
};

function compareVersions(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Is anything accepting connections on this port of this computer? */
function localPort(port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

// ---------- Windows ---------------------------------------------------------------------------

/** Windows Security Center state number -> { on, upToDate }. */
export function productState(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return { on: null, upToDate: null };
  return { on: ((v >> 12) & 0xf) === 1, upToDate: ((v >> 4) & 0xf) === 0 };
}

const HOME_EDITION = /^(Core|CoreN|CoreSingleLanguage|CoreCountrySpecific|Professional|ProfessionalN|ProfessionalWorkstation|ProfessionalEducation|ProfessionalSingleLanguage)$/i;

/** The JSON from src/win/safety.ps1 -> facts in the shape assess() takes. */
export function normalizeWinSafety(j, { support = SUPPORT, today = iso(Date.now()) } = {}) {
  if (!j) return null;
  const f = { platform: "win32", today, laptop: j.laptop === null || j.laptop === undefined ? null : Boolean(j.laptop), wmiRefused: j.wmi === false };
  const build = Number(j.version?.build);
  const isServer = /server/i.test(j.version?.type || "");
  const major = Number.isFinite(build) ? (build >= 22000 ? 11 : 10) : null;
  f.osName = major ? `Windows ${isServer ? "Server" : major}${j.version?.display ? ` ${j.version.display}` : ""}` : "Windows";

  const fw = j.firewall;
  const others = arr(j.firewallProducts).filter((p) => productState(p.state).on).map((p) => p.name);
  f.firewall = fw ? { on: Boolean(fw.private && fw.public), partly: Boolean(fw.private || fw.public || fw.domain), other: others[0] || null } : { on: others.length ? true : null, other: others[0] || null };

  const b = j.bitlocker;
  f.encryption = { state: b === 1 || b === 3 || b === 6 ? "on" : b === 2 ? "off" : b === 5 ? "suspended" : b === 7 ? "waiting" : null, name: "BitLocker (device encryption)" };

  // Which version, and does it still get security updates?
  f.support = { state: null };
  if (isServer || (j.version?.edition && !HOME_EDITION.test(j.version.edition))) f.support = { state: "unjudged", why: isServer ? "This is Windows Server." : "This is a work or school edition of Windows; its update dates are set by the organization." };
  else if (major === 10) f.support = { state: "ended", ended: support.windows.windows10End, extendedEnd: support.windows.windows10ExtendedEnd };
  else if (major === 11 && j.version?.display) {
    const end = support.windows.windows11[j.version.display];
    const known = Object.keys(support.windows.windows11);
    if (end) f.support = today > end ? { state: "version-ended", ended: end, version: j.version.display } : { state: "ok", until: end, version: j.version.display };
    else if (j.version.display > known[known.length - 1]) f.support = { state: "ok", version: j.version.display, newerThanTable: true };
  }

  const paused = j.pausedUntil && Date.parse(j.pausedUntil) > Date.parse(today) ? String(j.pausedUntil).slice(0, 10) : null;
  f.updates = { lastInstall: j.lastUpdate || null, daysSince: daysSince(j.lastUpdate, today), pausedUntil: paused, autoOff: j.noAutoUpdate === 1, pending: [] };

  const av = arr(j.antivirus).map((p) => ({ name: cleanText(p.name, 48) || "an antivirus program", ...productState(p.state) }));
  f.malware = { known: j.antivirus !== null && j.antivirus !== undefined, products: av, defender: j.defender || null };

  f.login = { autoLogin: j.autoLogon === null || j.autoLogon === undefined ? null : String(j.autoLogon) === "1", screenLock: null };
  f.uacOff = j.uac === 0;
  f.remote = [];
  if (j.remoteDesktop === 0) f.remote.push({ what: "Remote Desktop", off: "Settings > System > Remote Desktop" });
  if (j.sshServer === true) f.remote.push({ what: "An SSH server (remote command line)", off: "Settings > System > Optional features, or the Services app (OpenSSH SSH Server)" });
  if (Number.isFinite(j.sharedFolders) && j.sharedFolders > 0) f.remote.push({ what: `File sharing (${j.sharedFolders} shared folder${j.sharedFolders === 1 ? "" : "s"})`, off: "right-click the folder > Properties > Sharing" });
  f.remoteKnown = j.remoteDesktop !== null && j.remoteDesktop !== undefined;

  const bk = j.backup;
  f.backup = bk ? { seen: bk.documentsInOneDrive ? "Your Documents folder is kept in OneDrive" : null, cloudOnly: Boolean(bk.documentsInOneDrive), hint: bk.oneDrive || bk.dropbox || bk.iCloudDrive ? "A cloud folder is set up on this computer, but your Documents folder is not inside it." : null } : { seen: null };
  return f;
}

// ---------- macOS ---------------------------------------------------------------------------------

export function macSupport(version, { support = SUPPORT } = {}) {
  const major = String(version || "").split(".")[0];
  if (!/^\d+$/.test(major)) return { state: null };
  const majors = Object.keys(support.macos.supported).map(Number);
  const row = support.macos.supported[major];
  if (row) return { state: "ok", version, latest: row.latest, behind: compareVersions(version, row.latest) < 0 };
  if (Number(major) > Math.max(...majors)) return { state: "ok", version, newerThanTable: true };
  return { state: "ended", version, apple: true };
}

async function macSafety(today) {
  const [fv, fw, gk, sip, lock, auto, tm, su, ver, icloud, batt, ssh, screen, files] = await Promise.all([
    run("fdesetup", ["status"]),
    run("socketfilterfw", ["--getglobalstate"]),
    run("spctl", ["--status"]),
    run("csrutil", ["status"]),
    run("sysadminctl", ["-screenLock", "status"]),
    run("defaults", ["read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"]),
    run("tmutil", ["destinationinfo"]),
    run("defaults", ["read", "/Library/Preferences/com.apple.SoftwareUpdate"]),
    run("sw_vers", ["-productVersion"]),
    run("defaults", ["read", "com.apple.finder", "FXICloudDriveDocuments"]),
    run("pmset", ["-g", "batt"]),
    localPort(22),
    localPort(5900),
    localPort(445),
  ]);
  const version = ver.stdout.trim();
  const sw = parseSoftwareUpdate(su.stdout);
  const lastInstall = sw?.lastInstall || parseInstallHistory(readText("/Library/Receipts/InstallHistory.plist"));
  const sl = parseScreenLock(`${lock.stdout}\n${lock.stderr}`);
  const t = parseTimeMachine(`${tm.stdout}\n${tm.stderr}`);
  const docsInICloud = icloud.ok && icloud.stdout.trim() === "1";
  const remote = [];
  if (ssh) remote.push({ what: "Remote Login (SSH)", off: "System Settings > General > Sharing" });
  if (screen) remote.push({ what: "Screen Sharing or Remote Management", off: "System Settings > General > Sharing" });
  if (files) remote.push({ what: "File Sharing", off: "System Settings > General > Sharing" });
  const fvOn = parseFileVault(`${fv.stdout}\n${fv.stderr}`);
  return {
    platform: "darwin",
    today,
    laptop: batt.ok ? /InternalBattery/.test(batt.stdout) : null,
    osName: `macOS ${version}`.trim(),
    firewall: { on: parseMacFirewall(fw.stdout), other: null },
    encryption: { state: fvOn === null ? null : fvOn ? "on" : "off", name: "FileVault" },
    support: macSupport(version),
    updates: { lastInstall, daysSince: daysSince(lastInstall, today), pausedUntil: null, autoOff: sw ? sw.autoInstallOS === false && sw.criticalInstall === false : false, autoPartly: sw ? sw.autoInstallOS === false : false, pending: sw?.pending || [] },
    malware: { builtIn: true, gatekeeper: parseGatekeeper(`${gk.stdout}\n${gk.stderr}`), sip: parseSip(sip.stdout) },
    login: { autoLogin: auto.missing ? null : auto.ok && auto.stdout.trim().length > 0, screenLock: sl },
    remote,
    remoteKnown: true,
    backup: t.configured ? { seen: "A Time Machine backup drive is set up" } : { seen: docsInICloud ? "Your Desktop and Documents folders appear to sync to iCloud" : null, cloudOnly: docsInICloud, timeMachine: t.configured },
  };
}

// ---------- Linux -------------------------------------------------------------------------------

export function linuxSupport(release, csvText, today) {
  if (release.SUPPORT_END && /^\d{4}-\d{2}-\d{2}$/.test(release.SUPPORT_END)) {
    return today > release.SUPPORT_END ? { state: "ended", ended: release.SUPPORT_END } : { state: "ok", until: release.SUPPORT_END };
  }
  const row = parseDistroCsv(csvText, release.VERSION_ID);
  if (!row || !row.eol) return { state: null };
  if (today <= row.eol) return { state: "ok", until: row.eol };
  return { state: "ended", ended: row.eol, extendedEnd: row.eolEsm && today <= row.eolEsm ? row.eolEsm : null, extendedName: release.ID === "ubuntu" ? "Ubuntu Pro" : "long-term support" };
}

async function linuxSafety(today) {
  const rel = parseOsRelease(readText("/etc/os-release") || readText("/usr/lib/os-release"));
  const csv = rel.ID === "ubuntu" || rel.ID === "debian" ? readText(`/usr/share/distro-info/${rel.ID}.csv`) : null;
  const root = linuxDevice(mountFor(parseMountinfo(readText("/proc/self/mountinfo")), "/"));
  const ufw = /^\s*ENABLED\s*=\s*yes/im.test(readText("/etc/ufw/ufw.conf") || "");
  const firewalld = ufw ? false : (await run("systemctl", ["is-active", "firewalld"], { timeoutMs: 4000 })).stdout.trim() === "active";
  let laptop = null;
  try {
    laptop = fs.readdirSync("/sys/class/power_supply").some((n) => /^BAT/i.test(n));
  } catch {
    /* no such folder */
  }
  const ports = new Set([...parseListening(readText("/proc/net/tcp")), ...parseListening(readText("/proc/net/tcp6"))]);
  const remote = [];
  if (ports.has(22)) remote.push({ what: "An SSH server (remote command line)", off: "sudo systemctl disable --now ssh" });
  if (ports.has(3389)) remote.push({ what: "Remote Desktop", off: "Settings > Sharing (or System > Remote Desktop)" });
  if (ports.has(5900)) remote.push({ what: "Screen sharing (VNC)", off: "Settings > Sharing" });
  if (ports.has(445)) remote.push({ what: "File sharing (Samba)", off: "sudo systemctl disable --now smbd" });
  const waiting = parseUpdatesAvailable(readText("/var/lib/update-notifier/updates-available"));
  let lastInstall = null;
  for (const f of ["/var/lib/apt/periodic/upgrade-stamp", "/var/log/dpkg.log", "/var/lib/dnf/history.sqlite"]) {
    try {
      const d = iso(fs.statSync(f).mtimeMs);
      if (!lastInstall || d > lastInstall) lastInstall = d;
    } catch {
      /* not this kind of system */
    }
  }
  const auto20 = readText("/etc/apt/apt.conf.d/20auto-upgrades");
  const gdm = `${readText("/etc/gdm3/custom.conf") || ""}\n${readText("/etc/gdm/custom.conf") || ""}`;
  const lightdm = readText("/etc/lightdm/lightdm.conf") || "";
  const autoLogin = /^\s*AutomaticLoginEnable\s*=\s*true/im.test(gdm) || /^\s*autologin-user\s*=\s*\S+/im.test(lightdm);
  return {
    platform: "linux",
    today,
    laptop,
    osName: cleanText(rel.PRETTY_NAME, 48) || "Linux",
    firewall: { on: ufw || firewalld ? true : null, other: null, linux: true },
    encryption: { state: root.disk ? (root.encrypted ? "on" : "off") : null, name: "Disk encryption (LUKS)" },
    support: linuxSupport(rel, csv, today),
    updates: {
      lastInstall,
      daysSince: daysSince(lastInstall, today),
      anyPackage: true, // the date of the last package change of any kind, not only of a system update
      pausedUntil: null,
      autoOff: auto20 !== null && !/Unattended-Upgrade\s+"1"/.test(auto20),
      pending: waiting && waiting.security > 0 ? [`${waiting.security} security update${waiting.security === 1 ? "" : "s"}`] : [],
      restartNeeded: fs.existsSync("/var/run/reboot-required"),
    },
    malware: null,
    login: { autoLogin: gdm.trim() || lightdm ? autoLogin : null, screenLock: null },
    remote,
    remoteKnown: readText("/proc/net/tcp") !== null,
    backup: { seen: null },
  };
}

export async function gatherSafety() {
  const today = iso(Date.now());
  if (PLATFORM === "win32") {
    const j = await runWinScript("safety");
    const f = normalizeWinSafety(j, { today });
    return f || { platform: PLATFORM, today, failed: true, osName: "Windows" };
  }
  if (PLATFORM === "darwin") return macSafety(today);
  if (PLATFORM === "linux") return linuxSafety(today);
  return { platform: PLATFORM, today, failed: true, osName: os.type() };
}

// ---------- judging ---------------------------------------------------------------------------

/** Facts -> { findings: [{ level, area, text }], steps: [] }. Pure. */
export function assess(f, { support = SUPPORT } = {}) {
  const findings = [];
  const steps = [];
  const add = (level, area, text) => findings.push({ level, area, text });
  const step = (s) => !steps.includes(s) && steps.push(s);
  const win = f.platform === "win32";
  const mac = f.platform === "darwin";

  // Firewall
  const fw = f.firewall || {};
  if (fw.other) add("ok", "firewall", `A firewall is on (${fw.other}).`);
  else if (fw.on === true) add("ok", "firewall", "The firewall is on.");
  else if (fw.on === false) {
    add(mac ? "warning" : "problem", "firewall", mac ? "The macOS firewall is off. At home behind a router that is a small risk; on public Wi-Fi it matters more." : "The firewall is off, or off for some kinds of network.");
    step(mac ? "Turn the firewall on: System Settings > Network > Firewall." : "Turn the firewall on: Settings > Privacy & security > Windows Security > Firewall & network protection, and switch it on for every network type.");
  } else if (fw.linux) {
    add("note", "firewall", "I could not see a firewall turned on. Behind a home router that is common on Linux; on a laptop that joins public Wi-Fi, turn one on.");
    step("If this computer joins public Wi-Fi, turn on the firewall: sudo ufw enable");
  } else add("note", "firewall", "I could not tell whether the firewall is on.");

  // Disk encryption
  const enc = f.encryption || {};
  const laptopWords = f.laptop === false ? "" : " This matters most on a laptop.";
  if (enc.state === "on") add("ok", "encryption", `Disk encryption is on (${enc.name}). If this computer is lost or stolen, nobody can read its files without your password.`);
  else if (enc.state === "off") {
    add(f.laptop === false ? "note" : "warning", "encryption", `Disk encryption is off. If this computer is lost or stolen, someone can read its files by removing the drive.${laptopWords}`);
    step(
      mac
        ? "Turn on FileVault: System Settings > Privacy & Security > FileVault. Keep the recovery key somewhere safe."
        : win
          ? "Turn on encryption: Settings > Privacy & security > Device encryption (or search for \"BitLocker\"). Save the recovery key to your Microsoft account or on paper."
          : "Full-disk encryption on Linux is chosen when the system is installed. Without it, keep sensitive files in an encrypted folder or drive.",
    );
  } else if (enc.state === "suspended") {
    add("warning", "encryption", "Disk encryption is set up but paused (suspended), so the drive is not protected right now. This can happen during an update and should clear after a restart.");
    step("Restart the computer. If encryption is still paused, open \"Manage BitLocker\" and choose Resume protection.");
  } else if (enc.state === "waiting") {
    add("warning", "encryption", "Disk encryption is waiting to be finished. The drive is not protected until you sign in with a Microsoft account or turn BitLocker on.");
    step("Finish turning on encryption: Settings > Privacy & security > Device encryption.");
  } else add("note", "encryption", `I could not tell whether disk encryption is on.${win ? " Look in Settings > Privacy & security > Device encryption." : ""}`);

  // Still getting security updates?
  const s = f.support || {};
  const asOf = support.asOf;
  if (s.state === "ended" && win) {
    const recent = f.updates?.daysSince !== null && f.updates?.daysSince !== undefined && f.updates.daysSince <= 60;
    if (recent) add("warning", "support", `This is Windows 10. Normal security updates ended in ${monthYear(s.ended)}. This PC still received an update recently, so it looks enrolled in Microsoft's Extended Security Updates, which run until ${monthYear(s.extendedEnd)}.`);
    else add("problem", "support", `This is Windows 10, which stopped getting normal security updates in ${monthYear(s.ended)}. Unless this PC is enrolled in Microsoft's Extended Security Updates (available until ${monthYear(s.extendedEnd)}), new security holes are no longer being fixed.`);
    step("Move to Windows 11 if this PC can run it (Settings > Windows Update shows whether it can). If it cannot, enroll in Extended Security Updates there, and plan to replace the PC.");
  } else if (s.state === "version-ended") {
    add("problem", "support", `This version of Windows 11 (${s.version}) stopped getting security updates in ${monthYear(s.ended)}. A newer version is free.`);
    step("Open Settings > Windows Update and install the newest version of Windows 11.");
  } else if (s.state === "ended" && s.apple) {
    add("problem", "support", `This Mac runs macOS ${s.version}. Apple's newest security updates (${monthYear(support.macos.latestDate)}) were only for macOS ${Object.keys(support.macos.supported).sort((a, b) => b - a).join(", ")}, so this version is very likely no longer being fixed. Apple does not announce end dates.`);
    step("Open System Settings > General > Software Update and upgrade to a newer macOS if this Mac can run one. If it cannot, be careful with it online and plan to replace it.");
  } else if (s.state === "ended") {
    add("problem", "support", `This version of the system stopped getting security updates in ${monthYear(s.ended)}.${s.extendedEnd ? ` Paid or sign-up extended updates (${s.extendedName}) run until ${monthYear(s.extendedEnd)}.` : ""}`);
    step("Upgrade to a release that still gets security updates.");
  } else if (s.state === "ok") {
    const until = s.until ? ` until ${monthYear(s.until)}` : "";
    add("ok", "support", `${f.osName} still gets security updates${until}${f.platform === "linux" && s.until ? ", according to this system's own release list" : ""}.${s.newerThanTable ? " (It is newer than the list bundled with this version of Computer Vitals.)" : ""}`);
    if (s.behind) {
      add("warning", "updates", `A newer update exists for this Mac: at least macOS ${s.latest} (${monthYear(support.macos.latestDate)}). This Mac has ${s.version}.`);
      step("Install the waiting update: System Settings > General > Software Update.");
    }
  } else if (s.state === "unjudged") add("note", "support", `${s.why} I did not judge its update dates.`);
  else add("note", "support", "I could not tell whether this version of the system still gets security updates.");

  // Updates
  const u = f.updates || {};
  const where = mac ? "System Settings > General > Software Update" : win ? "Settings > Windows Update" : "open your system's updater (on Ubuntu: Software Updater, or run sudo apt upgrade)";
  if (u.pending?.length) {
    add("warning", "updates", `Updates are waiting to be installed: ${u.pending.slice(0, 4).map((x) => cleanText(x, 60)).join(", ")}${u.pending.length > 4 ? ` and ${u.pending.length - 4} more` : ""}.`);
    step(`Install the waiting updates: ${where}.`);
  }
  if (u.pausedUntil) {
    add("warning", "updates", `Updates are paused until ${u.pausedUntil}.`);
    step(`Resume updates: ${where}.`);
  }
  if (u.daysSince !== null && u.daysSince !== undefined && !s.behind) {
    const ago = u.daysSince <= 1 ? "in the last day" : `${u.daysSince} days ago`;
    if (u.daysSince > 90 && !mac) {
      add("warning", "updates", `${u.anyPackage ? "Software on this system was last installed or updated" : "The last system update was installed"} ${ago}. Security fixes come out every month.`);
      step(`Check for updates: ${where}.`);
    } else if (u.daysSince > 90) add("note", "updates", `The last macOS update was installed ${ago}.`);
    else if (!u.pending?.length) add("ok", "updates", u.anyPackage ? `Software on this system was last installed or updated ${ago}.` : `The last system update was installed ${ago}.`);
  } else if ((u.daysSince === null || u.daysSince === undefined) && !u.pending?.length && !s.behind) add("note", "updates", "I could not see when the last update was installed.");
  if (u.autoOff) {
    add("warning", "updates", "Automatic updates are turned off.");
    step(`Turn on automatic updates: ${where}.`);
  } else if (u.autoPartly) add("note", "updates", "macOS updates are not set to install by themselves, so someone has to click Install. Security responses still install automatically.");
  if (u.restartNeeded) add("note", "updates", "A restart is needed to finish installing updates.");

  // Malware protection
  const m = f.malware;
  if (win && m) {
    const on = m.products.filter((p) => p.on);
    const stale = on.filter((p) => p.upToDate === false);
    const off = m.products.filter((p) => p.on === false && !/defender/i.test(p.name));
    if (on.length) {
      add(stale.length === on.length ? "warning" : "ok", "malware", stale.length === on.length ? `${on.map((p) => p.name).join(" and ")} is on, but its virus definitions are out of date.` : `Antivirus is on and up to date (${on.map((p) => p.name).join(", ")}).`);
      if (stale.length === on.length) step("Open your antivirus and update it, or open Windows Security > Virus & threat protection > Protection updates.");
    } else if (m.defender?.enabled && m.defender?.realtime) add("ok", "malware", "Antivirus is on (Windows Defender).");
    else if (m.known) {
      add("problem", "malware", "No antivirus is switched on.");
      step("Turn on Windows Security: Settings > Privacy & security > Windows Security > Virus & threat protection. It is built in and free.");
    } else add("note", "malware", "I could not tell whether antivirus is on. Look in Windows Security > Virus & threat protection.");
    if (off.length && (on.length || m.defender?.enabled)) add("note", "malware", `${off.map((p) => p.name).join(" and ")} is installed but not running, often an expired trial. Windows Defender is covering for it; you can uninstall the other one.`);
  } else if (mac && m) {
    if (m.gatekeeper === false) {
      add("warning", "malware", "Gatekeeper is off. It is the part of macOS that stops apps from unknown makers opening without a warning.");
      step("Turn Gatekeeper back on: System Settings > Privacy & Security > allow apps from \"App Store & Known Developers\".");
    }
    if (m.sip === false) {
      add("warning", "malware", "System Integrity Protection is off. It stops software, including malware, from changing macOS itself.");
      step("Turn System Integrity Protection back on (this needs a restart into Recovery; Apple's support site has the steps).");
    }
    if (m.gatekeeper !== false && m.sip !== false) add("ok", "malware", `The built-in macOS protections are on${m.gatekeeper === null || m.sip === null ? " as far as I could see" : ""} (Gatekeeper, System Integrity Protection, and the XProtect malware scanner).`);
  }
  if (f.uacOff) {
    add("warning", "malware", "User Account Control is off, so programs can make system-wide changes without asking you.");
    step("Turn User Account Control back on: search for \"Change User Account Control settings\" and move the slider up.");
  }

  // Login
  const l = f.login || {};
  if (l.autoLogin === true) {
    add("warning", "login", "This computer signs in by itself without asking for a password. Anyone who opens it has everything.");
    step(mac ? "Turn off automatic login: System Settings > Users & Groups > \"Automatically log in as\" > Off." : win ? "Turn off automatic sign-in: run \"netplwiz\" and tick \"Users must enter a user name and password\"." : "Turn off automatic login in Settings > Users.");
  } else if (l.autoLogin === false) add("ok", "login", "A password (or fingerprint, face or PIN) is needed to sign in after start-up.");
  if (l.screenLock?.on === false) {
    add("warning", "login", "The screen does not lock when the Mac sleeps or the screen saver starts.");
    step("Require a password after sleep: System Settings > Lock Screen > \"Require password after screen saver begins or display is turned off\".");
  } else if (l.screenLock?.on && l.screenLock.delaySec > 900) add("note", "login", `After the screen turns off, the Mac waits ${Math.round(l.screenLock.delaySec / 60)} minutes before asking for the password again.`);
  else if (l.screenLock?.on) add("ok", "login", "The screen locks when it turns off.");

  // Backup
  const b = f.backup || {};
  if (b.seen && !b.cloudOnly) add("ok", "backup", `${b.seen}. I can't see when it last ran, so check that now and then.`);
  else if (b.seen) {
    add("note", "backup", `${b.seen}. That protects those files if the computer dies, but it is not a full backup: a file deleted or damaged here is deleted or damaged there too.`);
    step(mac ? "For a real backup, plug in an external drive and turn on Time Machine (System Settings > General > Time Machine), or use a backup service." : "For a real backup, plug in an external drive and turn on File History, or use a backup service.");
  } else {
    add("warning", "backup", `I could not see a backup. ${b.hint ? `${b.hint} ` : ""}That does not prove there is none: backup apps I do not know about would not show up here.`);
    step(mac ? "If you have no backup: plug in an external drive and turn on Time Machine (System Settings > General > Time Machine)." : win ? "If you have no backup: turn on OneDrive folder backup (Settings > Accounts > Windows Backup), or plug in an external drive and use File History." : "If you have no backup: set one up with the Backups app (Deja Dup) and an external drive.");
  }

  // Remote access
  if (f.remote?.length) {
    for (const r of f.remote) add("note", "remote", `${r.what} is turned on. That lets other devices on your network try to connect to this computer. Fine if you use it; if not, turn it off (${r.off}).`);
  } else if (f.remoteKnown) add("ok", "remote", "No remote-access features are turned on.");

  if (f.wmiRefused) add("note", "check", "Windows did not answer some of my questions (its management service, WMI, refused or is not working), so this check is less complete than usual. Restarting the computer usually fixes this.");

  return { findings, steps, asOf };
}

const MARK = { problem: "[problem]", warning: "[warning]", note: "[note]   ", ok: "[ok]     " };

export function renderSafety(f) {
  const head = `Computer Vitals: safety check${f.osName ? ` (${f.osName})` : ""}`;
  if (f.failed) return `${head}\n\nI could not read this computer's security settings.`;
  const a = assess(f);
  const count = (lv) => a.findings.filter((x) => x.level === lv).length;
  const bits = [];
  if (count("problem")) bits.push(`${count("problem")} to fix`);
  if (count("warning")) bits.push(`${count("warning")} worth fixing`);
  if (count("note")) bits.push(`${count("note")} to know about`);
  bits.push(`${count("ok")} fine`);
  const lines = [head, "", `Summary: ${bits.join(", ")}.`, "", "What I found"];
  const order = { problem: 0, warning: 1, note: 2, ok: 3 };
  for (const x of [...a.findings].sort((p, q) => order[p.level] - order[q.level])) lines.push(`${MARK[x.level]} ${x.text}`);
  if (a.steps.length) {
    lines.push("", "What to do");
    a.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  }
  lines.push(
    "",
    `About this check: it reads settings only. It is not a virus scan: it does not look inside files, and it cannot tell whether this computer is already infected. Nothing was changed and nothing was sent anywhere. ${f.platform === "linux" ? "" : `Which versions still get updates comes from a list bundled with this version of Computer Vitals, as of ${a.asOf}.`}`.trim(),
  );
  return lines.join("\n");
}
