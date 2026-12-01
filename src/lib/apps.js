// Turns a raw list of running processes into "apps" a person would recognize, and explains the
// well-known background ones in plain words: what it is, whether it is normal, whether it stops
// by itself, and what to do. Pure: no system calls here.
import path from "node:path";

import { cleanText } from "./text.js";

// kind: scan, update, index, sync and backup are work that ends by itself.
const TEMPORARY = new Set(["scan", "update", "index", "sync", "backup"]);
export const isTemporary = (kind) => TEMPORARY.has(kind);

const BROWSER_NOTE = "Every open tab and every extension uses memory and some processor time. Close the tabs you are not using, and remove extensions you do not need.";
const VM_NOTE = "A virtual machine or container tool is running. These set aside a lot of memory for themselves. Shut them down when you are not using them.";
const AV_NOTE = "Your antivirus checking files. This is normal and a scan finishes by itself. Do not turn it off.";
const SYNC_NOTE = "Copying files to or from the cloud. It stops when everything is in sync. You can pause it from its own menu if you need the speed now.";

const K = (title, kind, note = null) => ({ title, kind, note });

const WINDOWS = [
  [["msmpeng", "mpdefendercoreservice", "nissrv", "defenderaiplatformhost"], K("Windows Security (virus scan)", "scan", "The built-in antivirus checking files. This is normal and it finishes by itself, usually within the hour. Leave it running; do not turn it off.")],
  [["tiworker", "trustedinstaller", "mousocoreworker", "usoclient", "wuauclt", "musnotification", "musnotificationux", "monotificationux"], K("Windows Update", "update", "Windows is downloading or installing updates. This is normal. Let it finish, then restart the computer when it asks.")],
  [["searchindexer", "searchprotocolhost", "searchfilterhost"], K("Windows Search (indexing files)", "index", "Windows is making a list of your files so that searching is fast. Normal after an update or after adding many files. It finishes by itself.")],
  [["compattelrunner"], K("Windows compatibility check", "index", "A Microsoft background task that checks this computer before updates. It finishes by itself.")],
  [["wsappx", "appxsvc"], K("Microsoft Store (app updates)", "update", "Apps from the Microsoft Store are being installed or updated. It finishes by itself.")],
  [["officeclicktorun"], K("Microsoft Office updater", "update", "Office is checking for or installing an update. It finishes by itself.")],
  [["msiexec"], K("A program installer (Windows Installer)", "update", "A program is being installed, updated or repaired. It finishes by itself.")],
  [["dfrgui", "defrag"], K("Drive optimization", "scan", "Windows tidying up the drive. It finishes by itself.")],
  [["onedrive", "onedrive.sync.service", "filecoauth"], K("OneDrive", "sync", SYNC_NOTE)],
  [["dropbox"], K("Dropbox", "sync", SYNC_NOTE)],
  [["googledrivefs"], K("Google Drive", "sync", SYNC_NOTE)],
  [["iclouddrive", "icloudservices", "icloud", "icloudphotos"], K("iCloud", "sync", SYNC_NOTE)],
  [["system"], K("Windows itself (System)", "system", "The core of Windows and its hardware drivers. If it stays busy for a long time, a restart usually calms it down. If it does not, a hardware driver needs updating.")],
  [["memory compression"], K("Windows memory compression", "system", "Windows squeezing memory to make room. A large number here means memory is tight.")],
  [["dwm"], K("Desktop Window Manager (draws the screen)", "system", "Part of Windows that draws every window. If it is busy all the time, update the graphics driver.")],
  [["explorer"], K("Windows Explorer (desktop, taskbar, file windows)", "system", "Part of Windows. If it misbehaves, signing out and back in restarts it.")],
  [["wmiprvse", "wmiapsrv"], K("Windows system information service", "self", "Answers questions about the computer. This check itself keeps it busy for a few seconds.")],
  // Not a program at all: Windows' name for processor time that nobody is using.
  [["idle", "system idle process"], K("Idle time", "self")],
  [["chrome"], K("Google Chrome", "browser", BROWSER_NOTE)],
  [["msedge"], K("Microsoft Edge", "browser", BROWSER_NOTE)],
  [["firefox"], K("Firefox", "browser", BROWSER_NOTE)],
  [["brave"], K("Brave", "browser", BROWSER_NOTE)],
  [["opera", "vivaldi"], K("Web browser", "browser", BROWSER_NOTE)],
  [["msedgewebview2"], K("Edge WebView (web pages inside other apps)", "app", "Used by apps such as Teams, Outlook and Widgets to show web content. It closes when those apps close.")],
  [["ms-teams", "teams", "msteams"], K("Microsoft Teams", "app")],
  [["zoom"], K("Zoom", "app")],
  [["slack"], K("Slack", "app")],
  [["discord"], K("Discord", "app")],
  [["spotify"], K("Spotify", "app")],
  [["steam", "steamwebhelper", "steamservice"], K("Steam", "app")],
  [["epicgameslauncher", "epicwebhelper"], K("Epic Games Launcher", "app")],
  [["eadesktop", "eacefsubprocess", "eabackgroundservice", "ealocalhostsvc"], K("EA app", "app")],
  [["battle.net", "agent"], K("Battle.net", "app")],
  [["outlook", "olk"], K("Outlook", "app")],
  [["winword"], K("Word", "app")],
  [["excel"], K("Excel", "app")],
  [["powerpnt"], K("PowerPoint", "app")],
  [["code"], K("Visual Studio Code", "app")],
  [["claude"], K("Claude", "app")],
  [["vmmem", "vmmemwsl", "vmwp", "vmware-vmx", "virtualboxvm", "vboxheadless", "com.docker.backend", "docker desktop", "wslservice", "vmcompute"], K("Virtual machines (WSL, Docker or similar)", "vm", VM_NOTE)],
  [["mcshield", "mfemms", "mfevtps", "mcuicnt", "mcapexe", "mccspservicehost", "modulecoreservice"], K("McAfee antivirus", "scan", AV_NOTE)],
  [["avp", "avpui"], K("Kaspersky antivirus", "scan", AV_NOTE)],
  [["avastsvc", "avastui", "aswengsrv", "aswidsagent"], K("Avast antivirus", "scan", AV_NOTE)],
  [["avgsvc", "avgui"], K("AVG antivirus", "scan", AV_NOTE)],
  [["nortonsecurity", "nortonsvc", "ns"], K("Norton antivirus", "scan", AV_NOTE)],
  [["bdservicehost", "bdagent", "vsserv"], K("Bitdefender antivirus", "scan", AV_NOTE)],
  [["mbam", "mbamservice"], K("Malwarebytes", "scan", AV_NOTE)],
  [["ekrn", "egui"], K("ESET antivirus", "scan", AV_NOTE)],
];

// Windows pieces nobody needs to see one by one. They are added up under one line.
const WINDOWS_BACKGROUND = new Set(
  (
    "svchost services lsass csrss wininit winlogon smss registry fontdrvhost sihost taskhostw runtimebroker ctfmon conhost dllhost " +
    "spoolsv audiodg lsaiso ngciso searchhost startmenuexperiencehost shellexperiencehost shellhost textinputhost widgets widgetservice " +
    "widgetboard wudfhost unsecapp securityhealthservice securityhealthsystray sgrmbroker servicehost uihost lockapp logonui " +
    "backgroundtaskhost applicationframehost systemsettings systemsettingsbroker useroobebroker aggregatorhost dashost wlanext " +
    "crossdeviceservice crossdeviceresume phoneexperiencehost gamingservices gamingservicesnet locator sppsvc mousocoreworker " +
    "smartscreen taskmgr sdxhelper backgroundtransferhost"
  ).split(" "),
);
for (const spaced of ["secure system", "system interrupts", "interrupts"]) WINDOWS_BACKGROUND.add(spaced);
const WINDOWS_BACKGROUND_INFO = K("Windows background services", "system", "Many small parts of Windows added together. This is normal; do not end them.");

const MAC = [
  [["kernel_task"], K("macOS itself (kernel_task)", "heat", "The core of macOS. When it shows heavy processor use, the Mac is usually hot and is holding the processor back on purpose to cool down. Keep the vents clear and the Mac on a hard, flat surface. It is not something you can quit.")],
  [["windowserver"], K("WindowServer (draws the screen)", "system", "Part of macOS that draws everything on screen. It works harder with many windows, several displays or moving wallpaper.")],
  [["mds", "mds_stores", "mdworker", "mdworker_shared", "mdsync", "mdbulkimport", "corespotlightd", "spotlightknowledged", "spotlight"], K("Spotlight (indexing files)", "index", "macOS is making a list of your files so that searching is fast. Normal after an update or after copying many files. It finishes by itself, usually within an hour or two.")],
  [["photoanalysisd", "photolibraryd", "mediaanalysisd", "mediaanalysisd-access"], K("Photos (sorting your photo library)", "index", "Photos is looking through pictures for faces and scenes. It runs while the Mac is plugged in and finishes by itself; a big library can take a few days.")],
  [["backupd", "backupd-helper"], K("Time Machine backup", "backup", "A backup is running. It finishes by itself. Let it.")],
  [["bird", "cloudd", "fileproviderd", "nsurlsessiond"], K("iCloud (syncing files)", "sync", SYNC_NOTE)],
  [["softwareupdated", "installd", "system_installd", "mobileassetd", "softwareupdatenotificationmanager"], K("macOS software update", "update", "macOS is downloading or installing an update. This is normal. Let it finish and restart when it asks.")],
  [["xprotect", "xprotectservice", "xprotectpluginservice", "xprotectremediator"], K("macOS malware scan (XProtect)", "scan", "The built-in malware scan. It finishes by itself.")],
  [["trustd", "syspolicyd"], K("macOS security checks", "scan", "macOS checking that apps are safe to open. Short bursts are normal.")],
  [["wallpaperaerialsextension", "wallpapervideoextension", "screensaverengine", "legacyscreensaver"], K("Moving wallpaper or screen saver", "app", "The animated wallpaper or screen saver. Choosing a still picture in System Settings > Wallpaper saves processor time and battery.")],
  [["vtdecoderxpcservice", "vtencoderxpcservice"], K("Video playback", "app", "Shows that a video is playing or being recorded somewhere.")],
  [["safari", "com.apple.webkit.webcontent", "com.apple.webkit.gpu", "com.apple.webkit.networking"], K("Safari", "browser", BROWSER_NOTE)],
  [["google chrome"], K("Google Chrome", "browser", BROWSER_NOTE)],
  [["microsoft edge"], K("Microsoft Edge", "browser", BROWSER_NOTE)],
  [["firefox"], K("Firefox", "browser", BROWSER_NOTE)],
  [["brave browser", "arc", "opera", "vivaldi"], K("Web browser", "browser", BROWSER_NOTE)],
  [["ios simulator", "simulator"], K("iOS Simulator", "vm", "A pretend iPhone used for making apps. It uses a lot of memory. Quit Simulator when you are not using it.")],
  [["docker", "com.docker.virtualization", "com.docker.backend", "com.apple.virtualization.virtualmachine", "virtual machine service", "qemu-system-aarch64", "qemu-system-x86_64", "vmware fusion", "parallels desktop", "prl_vm_app", "utm"], K("Virtual machines (Docker or similar)", "vm", VM_NOTE)],
  [["dropbox"], K("Dropbox", "sync", SYNC_NOTE)],
  [["onedrive"], K("OneDrive", "sync", SYNC_NOTE)],
  [["google drive"], K("Google Drive", "sync", SYNC_NOTE)],
  [["avast", "avast security", "com.avast.daemon"], K("Avast antivirus", "scan", AV_NOTE)],
  [["finder"], K("Finder", "system", "Part of macOS: the desktop and file windows.")],
  [["claude"], K("Claude", "app")],
];
const MAC_BACKGROUND_INFO = K("macOS background services", "system", "Many small parts of macOS added together. This is normal; they are not something to quit.");
const MAC_SYSTEM_PATH = /^(\/System\/|\/usr\/libexec\/|\/usr\/sbin\/|\/usr\/bin\/|\/sbin\/|\/bin\/|\/Library\/Apple\/)/;

const LINUX = [
  [["gnome-shell", "plasmashell", "kwin_x11", "kwin_wayland", "cinnamon", "xfwm4", "mutter"], K("Desktop (draws the screen and windows)", "system", "Part of the desktop. Logging out and back in restarts it.")],
  [["xorg", "xwayland"], K("Display server (draws the screen)", "system", "Part of the desktop.")],
  [["tracker-miner-f", "tracker-extract", "baloo_file", "baloo_file_extr", "updatedb", "updatedb.mlocat", "updatedb.plocat"], K("File indexing", "index", "The system is making a list of your files so that searching is fast. It finishes by itself.")],
  [["packagekitd", "apt", "apt-get", "aptd", "dpkg", "unattended-upgr", "snapd", "dnf", "yum", "update-manager", "gnome-software", "flatpak"], K("Software updates", "update", "The system is checking for or installing updates. This is normal and finishes by itself.")],
  [["kswapd0", "kswapd1", "kcompactd0"], K("Memory juggling (kswapd)", "system", "The system is short on memory and is busy moving things out to the disk.")],
  [["firefox", "firefox-bin", "firefox-esr", "web content", "isolated web co", "privileged cont", "webextensions", "socket process", "rdd process", "isolated servic"], K("Firefox", "browser", BROWSER_NOTE)],
  [["chrome", "google-chrome", "chrome_crashpad"], K("Google Chrome", "browser", BROWSER_NOTE)],
  [["chromium", "chromium-browse"], K("Chromium", "browser", BROWSER_NOTE)],
  [["qemu-system-x86", "qemu-system-aar", "vboxheadless", "virtualboxvm", "dockerd", "containerd", "containerd-shim", "vmware-vmx"], K("Virtual machines or containers", "vm", VM_NOTE)],
  [["dropbox"], K("Dropbox", "sync", SYNC_NOTE)],
  [["clamd", "freshclam", "clamscan"], K("ClamAV antivirus", "scan", AV_NOTE)],
  [["claude"], K("Claude", "app")],
];
const LINUX_BACKGROUND = /^(systemd(-.*)?|\(sd-pam\)|dbus-daemon|dbus-broker(-lau.*)?|networkmanager|polkitd|udisksd|upowerd|rtkit-daemon|accounts-daemon|wpa_supplicant|avahi-daemon|cron|rsyslogd|pipewire(-pulse)?|wireplumber|pulseaudio|gvfsd.*|gsd-.*|at-spi.*|ibus-.*|xdg-.*|gdm.*|sshd|agetty|login|irqbalance|thermald|colord|cupsd|cups-browsed|modemmanager|snapfuse|multipathd|power-profiles-|switcheroo-cont|bluetoothd|fwupd|evolution-.*|goa-.*|gnome-keyring-d|dconf-service)$/;
const LINUX_BACKGROUND_INFO = K("System background services", "system", "Many small parts of the system added together. This is normal.");
const LINUX_KERNEL_INFO = K("The Linux kernel", "system", "The core of the system. Not something to stop.");

function table(rows) {
  const m = new Map();
  for (const [names, info] of rows) for (const n of names) m.set(n, info);
  return m;
}
const TABLES = { win32: table(WINDOWS), darwin: table(MAC), linux: table(LINUX) };

/** macOS: the app a process belongs to, from its program path. "Google Chrome Helper (Renderer)" counts as Google Chrome. */
export function macAppName(comm) {
  const c = String(comm || "").trim();
  if (/\/CoreSimulator\//.test(c)) return "iOS Simulator";
  const app = /\/([^/]+)\.app\//.exec(c);
  if (app) return app[1];
  if (c.startsWith("/")) return path.posix.basename(c);
  // Not a path but a title a program gave itself, such as "sshd: someone [priv]". Keep only the program part.
  return c.split(/[\s:]/)[0] || c;
}

/**
 * Who is this process, in words a person would recognize?
 * raw: { name, kernel? }. On macOS name is the full program path as ps prints it.
 * Returns { name, kind, note }.
 */
export function identify(platform, raw) {
  const t = TABLES[platform] || new Map();
  if (platform === "win32") {
    const base = String(raw.name || "").replace(/#\d+$/, "").replace(/\.exe$/i, "");
    const key = base.toLowerCase();
    const hit = t.get(key);
    if (hit) return { name: hit.title, kind: hit.kind, note: hit.note };
    if (WINDOWS_BACKGROUND.has(key)) return { name: WINDOWS_BACKGROUND_INFO.title, kind: "system", note: WINDOWS_BACKGROUND_INFO.note };
    return { name: cleanText(base, 48) || "unknown", kind: "app", note: null };
  }
  if (platform === "darwin") {
    const comm = String(raw.name || "");
    const name = macAppName(comm);
    const hit = t.get(name.toLowerCase());
    if (hit) return { name: hit.title, kind: hit.kind, note: hit.note };
    const isApp = /\/([^/]+)\.app\//.test(comm);
    const underSystemLibrary = comm.startsWith("/System/Library/");
    if ((!isApp && MAC_SYSTEM_PATH.test(comm)) || (isApp && underSystemLibrary)) return { name: MAC_BACKGROUND_INFO.title, kind: "system", note: MAC_BACKGROUND_INFO.note };
    return { name: cleanText(name, 48) || "unknown", kind: "app", note: null };
  }
  const name = String(raw.name || "").trim().replace(/\.exe$/i, "");
  const key = name.toLowerCase();
  const hit = t.get(key);
  if (hit) return { name: hit.title, kind: hit.kind, note: hit.note };
  if (raw.kernel) return { name: LINUX_KERNEL_INFO.title, kind: "system", note: LINUX_KERNEL_INFO.note };
  if (LINUX_BACKGROUND.test(key)) return { name: LINUX_BACKGROUND_INFO.title, kind: "system", note: LINUX_BACKGROUND_INFO.note };
  return { name: cleanText(name, 48) || "unknown", kind: "app", note: null };
}

/**
 * procs: [{ name, cpu, mem, kernel? }] with cpu as a percentage of ONE processor core and mem in bytes.
 * Returns apps: [{ name, kind, note, count, corePct, cpuPct, memBytes }], where cpuPct is the share
 * of the whole computer (all cores together).
 */
export function groupApps(platform, procs, cores) {
  const n = Math.max(1, cores || 1);
  const apps = new Map();
  for (const p of procs || []) {
    const id = identify(platform, p);
    let a = apps.get(id.name);
    if (!a) {
      a = { name: id.name, kind: id.kind, note: id.note, count: 0, corePct: 0, memBytes: 0 };
      apps.set(id.name, a);
    }
    a.count += 1;
    a.corePct += Number.isFinite(p.cpu) ? Math.max(0, p.cpu) : 0;
    a.memBytes += Number.isFinite(p.mem) ? Math.max(0, p.mem) : 0;
  }
  const list = [...apps.values()];
  for (const a of list) {
    a.corePct = Math.round(a.corePct * 10) / 10;
    a.cpuPct = Math.round((a.corePct / n) * 10) / 10;
  }
  return list;
}

export const topBy = (apps, key, count = 5) => [...(apps || [])].sort((a, b) => b[key] - a[key]).slice(0, count);
