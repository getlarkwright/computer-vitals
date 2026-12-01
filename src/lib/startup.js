// check_startup: what starts by itself with the computer. Read-only: it lists, it never turns
// anything on or off. Only program names are reported, never full command lines or file paths.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

import { readText } from "./run.js";
import { runWinScript, arr } from "./win.js";
import { parseDesktopEntry } from "./parse.js";
import { cleanText } from "./text.js";

const PLATFORM = process.platform;

const ADVICE = {
  keep: "Part of the system or a hardware driver. Leave it on.",
  security: "Security software. Leave it on.",
  sync: "Keeps cloud files in sync. Turn it off only if you do not use it.",
  updater: "Checks for updates to that program. Fine to leave on; turning it off means updating by hand.",
  optional: "Only needed if you want it running all the time. Safe to turn off: it still works when you open it yourself.",
  vpn: "Keeps a VPN ready. Leave it on if you use that VPN.",
  work: "Installed by a workplace or school to manage this computer. Leave it on.",
};

// [pattern matched against a lower-case name, display name, advice]
const KNOWN = [
  [/^securityhealth/, "Windows Security icon", "keep"],
  [/^rtkaud|realtek/, "Realtek audio (sound driver)", "keep"],
  [/^rtk|^igfx|^nvidia|^nvbackend|^amd|radeon|^intel|synaptics|^elan|dolby|^waves|conexant|displaylink|logitech|^logi|wacom/, null, "keep"],
  [/^onedrive(setup)?$/, "OneDrive", "sync"],
  [/dropbox/, "Dropbox", "sync"],
  [/googledrive|google drive/, "Google Drive", "sync"],
  [/icloud/, "iCloud", "sync"],
  [/^googlechromeautolaunch/, "Google Chrome, starting in the background", "optional"],
  [/^microsoftedgeautolaunch/, "Microsoft Edge, starting in the background", "optional"],
  [/keystone|googleupdater|google software update/, "Google updater for Chrome", "updater"],
  [/edgeupdate/, "Microsoft Edge updater", "updater"],
  [/microsoft\.?(auto)?update|autoupdate\.helper|msupdate/, "Microsoft AutoUpdate for Office", "updater"],
  [/adobe|acrotray|creative cloud/, "Adobe software", "updater"],
  [/teams/, "Microsoft Teams", "optional"],
  [/yourphone|phone link|crossdevice/, "Phone Link", "optional"],
  [/copilot/, "Copilot", "optional"],
  [/skype/, "Skype", "optional"],
  [/spotify/, "Spotify", "optional"],
  [/discord/, "Discord", "optional"],
  [/^steam|valvesoftware/, "Steam", "optional"],
  [/epicgames/, "Epic Games Launcher", "optional"],
  [/^eadm$|^eadesktop|electronic arts/, "EA app", "optional"],
  [/battle\.net/, "Battle.net", "optional"],
  [/gamingapp|xbox/, "Xbox app", "optional"],
  [/zoom/, "Zoom", "optional"],
  [/slack/, "Slack", "optional"],
  [/windowsterminal/, "Windows Terminal", "optional"],
  [/microsoftofficehub|officehub/, "Microsoft 365 app", "optional"],
  [/itunes|apple.?mobile/, "Apple device helper", "optional"],
  [/docker/, "Docker", "optional"],
  [/ollama/, "Ollama", "optional"],
  [/claude/, "Claude", "optional"],
  [/lenovo|vantage|supportassist|^(hp|dell|asus|acer|msi|samsung)/, null, "optional"],
  [/mcafee|norton|avast|avg|kaspersky|bitdefender|malwarebytes|eset|sophos|sentinel|crowdstrike|defender/, null, "security"],
  [/mullvad|nordvpn|expressvpn|proton|tailscale|wireguard|anyconnect|secureclient|globalprotect|paloalto|forticlient|openvpn/, null, "vpn"],
  [/jamf|intune|kandji|mosyle|addigy|munki/, null, "work"],
  [/brother|epson|canon|^hp\b|printer/, null, "optional"],
];

const camelWords = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " ").replace(/\s+/g, " ").trim();
// "LenovoVantageToolbar" -> "Lenovo Vantage Toolbar", but "iTunesHelper" keeps its "iTunes".
const splitCaps = (s) => (/\s/.test(s) ? s : s.replace(/([a-z]{3,})([A-Z])/g, "$1 $2"));

/** Startup items a person could reasonably switch off (everything except system parts and security software). */
export const optionalCount = (items) => (items || []).filter((x) => x.enabled && x.advice !== "keep" && x.advice !== "security" && x.advice !== "work").length;

/** A display name and advice for one startup entry. */
export function describe(rawName) {
  const cleaned = cleanText(
    String(rawName || "")
      .replace(/_[0-9A-F]{16,}$/i, "")
      .replace(/\.(lnk|exe|desktop|plist)$/i, ""),
    60,
  );
  const key = cleaned.toLowerCase();
  for (const [re, title, advice] of KNOWN) if (re.test(key)) return { name: title || splitCaps(cleaned), advice, titled: Boolean(title) };
  return { name: splitCaps(cleaned) || "unnamed", advice: null, titled: false };
}

// ---------- Windows ---------------------------------------------------------------------------

const offByte = (b) => Number.isFinite(b) && (b & 1) === 1;

/** The JSON from src/win/startup.ps1 -> a list of startup items. */
export function normalizeWinStartup(j) {
  if (!j || (j.commands === null && j.tasks === null)) return { readable: false, items: [], limits: [] };
  const approved = j.approved && typeof j.approved === "object" ? j.approved : {};
  const state = (name) => {
    for (const k of Object.keys(approved)) if (k.toLowerCase() === name.toLowerCase() || k.toLowerCase() === `${name.toLowerCase()}.lnk`) return approved[k];
    return undefined;
  };
  const seen = new Map();
  for (const c of arr(j.commands)) {
    if (!c || c.kind === "other" || c.kind === "system") continue; // other people's accounts, and Windows' own service accounts
    const d = describe(c.name || c.exe);
    const enabled = !offByte(state(String(c.name || "")));
    const prev = seen.get(d.name);
    if (!prev) seen.set(d.name, { name: d.name, advice: d.advice, enabled, scope: c.kind === "all" ? "everyone" : "you" });
    else prev.enabled = prev.enabled || enabled;
  }
  for (const t of arr(j.tasks)) {
    if (!t?.pkg) continue;
    const base = String(t.pkg).replace(/_[a-z0-9]{13}$/i, "");
    const short = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : base;
    const d = describe(short);
    const name = d.titled ? d.name : camelWords(short);
    const enabled = t.state === 2 || t.state === 4;
    const prev = seen.get(name);
    if (!prev) seen.set(name, { name, advice: d.advice, enabled, scope: "you" });
    else prev.enabled = prev.enabled || enabled;
  }
  return {
    readable: true,
    items: [...seen.values()],
    limits: ["Windows services and scheduled tasks also start in the background. They are not listed here."],
  };
}

// ---------- macOS ---------------------------------------------------------------------------------

/** File names in the LaunchAgents and LaunchDaemons folders -> grouped startup items. Apple's own are skipped. */
export function normalizeMacStartup(dirs) {
  const groups = new Map();
  let readable = false;
  for (const { files, scope } of dirs) {
    if (!files) continue;
    readable = true;
    for (const f of files) {
      if (!f.endsWith(".plist") || f.startsWith("com.apple.") || f.startsWith(".")) continue;
      const label = f.slice(0, -".plist".length);
      const words = label.split(".");
      const brew = /^homebrew\.mxcl\.(.+)$/.exec(label);
      // Labels read "com.maker.product"; the part after the first dot is what the patterns look at.
      const d = describe(brew ? brew[1] : words.slice(1).join(".") || label);
      const maker = words.length > 1 ? words[1].charAt(0).toUpperCase() + words[1].slice(1) : label;
      let name = d.name;
      if (brew) name = `${d.name} (installed with Homebrew)`;
      else if (!d.titled && d.advice) name = maker; // a known kind of software: group it under its maker
      else if (!d.titled) name = words.slice(1).join(" ") || label; // unknown: maker and product words
      const g = groups.get(name) || { name, advice: d.advice, enabled: true, scope, parts: 0 };
      g.parts += 1;
      if (scope === "everyone") g.scope = "everyone";
      groups.set(name, g);
    }
  }
  return {
    readable,
    items: [...groups.values()],
    limits: [
      "Apps you chose under \"Open at Login\" are not listed: macOS does not let other programs read that list without asking you. Look in System Settings > General > Login Items & Extensions.",
    ],
  };
}

function macStartup() {
  const list = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return null;
    }
  };
  return normalizeMacStartup([
    { files: list("/Library/LaunchAgents"), scope: "everyone" },
    { files: list("/Library/LaunchDaemons"), scope: "everyone" },
    { files: list(path.join(os.homedir(), "Library/LaunchAgents")), scope: "you" },
  ]);
}

// ---------- Linux -------------------------------------------------------------------------------

function linuxStartup() {
  const items = [];
  let readable = false;
  let systemParts = 0;
  const userDir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "autostart");
  const read = (dir) => {
    try {
      return fs.readdirSync(dir).filter((f) => f.endsWith(".desktop"));
    } catch {
      return null;
    }
  };
  const user = read(userDir);
  if (user) {
    readable = true;
    for (const f of user) {
      const e = parseDesktopEntry(readText(path.join(userDir, f)));
      const d = describe(e.name || f);
      items.push({ name: d.name, advice: d.advice, enabled: e.enabled, scope: "you" });
    }
  }
  const system = read("/etc/xdg/autostart");
  if (system) {
    readable = true;
    systemParts = system.length;
  }
  const limits = ["Background services managed by systemd are not listed."];
  if (systemParts) limits.unshift(`${systemParts} standard parts of the desktop also start at login. They are part of the system and are not listed.`);
  return { readable, items, limits };
}

// ---------- gather and report -------------------------------------------------------------------

export async function gatherStartup() {
  if (PLATFORM === "win32") return { platform: PLATFORM, ...normalizeWinStartup(await runWinScript("startup")) };
  if (PLATFORM === "darwin") return { platform: PLATFORM, ...macStartup() };
  if (PLATFORM === "linux") return { platform: PLATFORM, ...linuxStartup() };
  return { platform: PLATFORM, readable: false, items: [], limits: [] };
}

const HOW_OFF = {
  win32: "Open Settings > Apps > Startup and switch off the ones you do not need. (Or press Ctrl+Shift+Esc and open \"Startup apps\".)",
  darwin: "Open System Settings > General > Login Items & Extensions. Remove apps from \"Open at Login\", and switch off background items you do not need.",
  linux: "Open the \"Startup Applications\" app (or your desktop's settings for startup programs) and untick the ones you do not need.",
};
export const MANY_STARTUP = { win32: 10, darwin: 15, linux: 10 };

export function renderStartup(s) {
  const head = "Computer Vitals: startup check";
  if (!s.readable) return `${head}\n\nI could not read the list of startup programs on this computer.\n\n${HOW_OFF[s.platform] ? `To look yourself: ${HOW_OFF[s.platform]}` : ""}`.trim();
  const on = s.items.filter((x) => x.enabled).sort((a, b) => a.name.localeCompare(b.name));
  const off = s.items.filter((x) => !x.enabled);
  const lines = [head, ""];
  const one = on.length === 1;
  const what = s.platform === "darwin" ? (one ? "background helper installed by an app starts by itself" : "background helpers installed by apps start by themselves") : `program${one ? "" : "s"} start${one ? "s" : ""} by ${one ? "itself" : "themselves"} when you sign in`;
  lines.push(`${on.length === 0 ? "No" : on.length} ${what}.${off.length ? ` ${off.length} more ${off.length === 1 ? "is" : "are"} turned off.` : ""}`);
  if (on.length) {
    lines.push("", "Starts by itself");
    for (const x of on) {
      const parts = x.parts > 1 ? ` (${x.parts} background parts)` : "";
      lines.push(`- ${x.name}${parts}${x.advice ? `: ${ADVICE[x.advice]}` : ""}`);
    }
  }
  lines.push("", "What this means");
  const many = MANY_STARTUP[s.platform] ?? 10;
  const optional = optionalCount(s.items);
  const could = optional === 1 ? "1 of them is something you could turn off" : `${optional} of them are things you could turn off`;
  if (optional >= many) lines.push(`That is a lot. Each one makes the computer take longer to be ready after you sign in, and keeps using memory afterwards. ${could}.`);
  else if (on.length) lines.push(`That is a normal amount. Each one adds a little to how long the computer takes to be ready after you sign in.${optional ? ` ${could} if you do not need them running all the time.` : ""}`);
  else lines.push("Nothing extra is slowing down sign-in.");
  lines.push("Turning a program off here does not remove it. It only stops it from starting by itself.");
  if (HOW_OFF[s.platform]) lines.push("", "How to turn one off", HOW_OFF[s.platform]);
  if (s.limits?.length) {
    lines.push("", "What I can't see");
    for (const l of s.limits) lines.push(`- ${l}`);
  }
  lines.push("", "Nothing was changed.");
  return lines.join("\n");
}
