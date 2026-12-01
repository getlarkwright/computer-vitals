// check_disk and find_large_files: what is using the disk space. Read-only: files are counted,
// never opened, moved or deleted. check_disk reports sizes of standard folders only (no file
// names); find_large_files lists file names, and only in one standard folder picked from a fixed list.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

import { readText } from "./run.js";
import { runWinScript, arr } from "./win.js";
import { parseMountinfo } from "./parse.js";
import { driveSpace } from "./gather.js";
import { diskSize } from "./units.js";
import { cleanText } from "./text.js";

const PLATFORM = process.platform;
const YEAR_MS = 365 * 24 * 3600 * 1000;

export const FOLDERS = ["downloads", "desktop", "documents", "pictures", "videos", "music"];
const LABEL = { downloads: "Downloads", desktop: "Desktop", documents: "Documents", pictures: "Pictures", videos: PLATFORM === "darwin" ? "Movies" : "Videos", music: "Music" };

// Folders that are really one thing (a photo library, an app, a virtual machine). They are
// reported as a single item instead of the thousands of files inside.
const BUNDLE = /\.(photoslibrary|app|imovielibrary|fcpbundle|logicx|band|vmwarevm|pvm|utm|sparsebundle|aplibrary|musiclibrary|tvlibrary|xcarchive)$/i;

// ---------- counting ----------------------------------------------------------------------------

const realSize = (st) => (PLATFORM !== "win32" && Number.isFinite(st.blocks) ? st.blocks * 512 : st.size);

/**
 * Adds up a folder. Never follows links. Stops at the deadline or the entry limit and says so.
 * Returns { exists, denied, bytes, files, oldBytes, partial, unreadable, top }.
 */
export async function measure(root, { deadline = Date.now() + 20000, maxEntries = 2000000, top = 0, now = Date.now() } = {}) {
  const out = { exists: true, denied: false, bytes: 0, files: 0, oldBytes: 0, partial: false, unreadable: 0, top: [] };
  let entries = 0;
  const keep = (item) => {
    if (!top || (out.top.length >= top && item.bytes <= out.top[out.top.length - 1].bytes)) return;
    out.top.push(item);
    out.top.sort((a, b) => b.bytes - a.bytes);
    if (out.top.length > top) out.top.length = top;
  };

  // Adds up one folder tree; returns its total so a bundle can be listed as one item.
  // Reading is done in quick direct calls (far faster than queued ones for hundreds of thousands
  // of files), pausing regularly so the server stays responsive and other folders get their turn.
  let sinceYield = 0;
  async function walk(start, asBundle) {
    let subtotal = 0;
    let newest = 0;
    const stack = [start];
    while (stack.length) {
      if (Date.now() > deadline || entries > maxEntries) {
        out.partial = true;
        break;
      }
      const dir = stack.pop();
      let list;
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if (dir === root) {
          if (e.code === "ENOENT" || e.code === "ENOTDIR") out.exists = false;
          else out.denied = true;
        } else out.unreadable += 1;
        continue;
      }
      entries += list.length;
      for (const d of list) {
        if (d.isSymbolicLink()) continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (top && !asBundle && BUNDLE.test(d.name)) {
            const inner = await walk(full, true);
            keep({ rel: path.relative(root, full), bytes: inner.bytes, mtimeMs: inner.newest, bundle: true });
          } else stack.push(full);
          continue;
        }
        if (!d.isFile()) continue;
        let st;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        const size = realSize(st);
        out.bytes += size;
        out.files += 1;
        subtotal += size;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        if (now - st.mtimeMs > YEAR_MS) out.oldBytes += size;
        if (!asBundle) keep({ rel: path.relative(root, full), bytes: size, mtimeMs: st.mtimeMs, bundle: false });
      }
      sinceYield += list.length;
      if (sinceYield >= 2000) {
        sinceYield = 0;
        await new Promise((r) => setImmediate(r));
      }
    }
    return { bytes: subtotal, newest };
  }

  await walk(root, false);
  return out;
}

// ---------- where things are ----------------------------------------------------------------------

function linuxUserDirs(home) {
  const dirs = {};
  const text = readText(path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "user-dirs.dirs")) || "";
  const map = { DOWNLOAD: "downloads", DESKTOP: "desktop", DOCUMENTS: "documents", PICTURES: "pictures", VIDEOS: "videos", MUSIC: "music" };
  for (const m of text.matchAll(/^XDG_([A-Z]+)_DIR="?([^"\n]+)"?/gm)) {
    if (map[m[1]]) dirs[map[m[1]]] = m[2].replace(/^\$HOME/, home);
  }
  return dirs;
}

const REAL_FS = /^(ext[234]|xfs|btrfs|f2fs|zfs|ntfs3?|vfat|exfat|fuseblk|apfs|hfsplus|bcachefs)$/;

function linuxDrives(home) {
  const seen = new Set();
  const out = [];
  let other = 0;
  for (const m of parseMountinfo(readText("/proc/self/mountinfo"))) {
    if (!REAL_FS.test(m.fstype) || seen.has(m.source) || /^\/(snap|boot|run|sys|proc|dev|var\/lib\/(docker|snapd|containers))(\/|$)/.test(m.mount)) continue;
    seen.add(m.source);
    const space = driveSpace(m.mount);
    if (!space) continue;
    const label = m.mount === "/" ? "System drive" : home === m.mount || home.startsWith(`${m.mount}/`) ? "Home drive" : `Other drive ${(other += 1)}`;
    out.push({ label, system: m.mount === "/", ...space });
  }
  return out;
}

function macDrives() {
  const out = [];
  const main = driveSpace("/System/Volumes/Data") || driveSpace("/");
  if (main) out.push({ label: "Startup disk", system: true, ...main });
  let other = 0;
  try {
    for (const v of fs.readdirSync("/Volumes")) {
      const p = path.join("/Volumes", v);
      try {
        if (fs.realpathSync(p) === "/") continue;
      } catch {
        continue;
      }
      const space = driveSpace(p);
      // Volumes that share the startup disk's space (Recovery, and other parts of the same APFS
      // container) show the same size and free space; they are not another drive.
      const sameContainer = main && space && space.total === main.total && Math.abs(space.free - main.free) <= main.total * 0.001;
      if (space && !sameContainer) out.push({ label: `Other drive ${(other += 1)}`, system: false, ...space });
    }
  } catch {
    /* no /Volumes */
  }
  return out;
}

/** The standard places to measure on this computer, and its drives. Paths stay inside this module. */
export async function standardPlaces() {
  const home = os.homedir();
  const places = [];
  const add = (key, label, p, kind = "folder") => p && places.push({ key, label, path: p, kind });
  if (PLATFORM === "win32") {
    const j = (await runWinScript("folders")) || {};
    const f = j.folders || {};
    for (const k of FOLDERS) add(k, LABEL[k], f[k] || path.join(home, LABEL[k]));
    const sysDrive = j.systemDrive || process.env.SystemDrive || "C:";
    if (j.sid) add("trash", "Recycle Bin", `${sysDrive}\\$Recycle.Bin\\${j.sid}`, "trash");
    add("temp", "Temporary files", f.temp || os.tmpdir(), "temp");
    if (f.appData) add("phone", "iPhone and iPad backups", path.join(f.appData, "Apple Computer", "MobileSync", "Backup"), "phone");
    add("phone2", "iPhone and iPad backups", path.join(f.profile || home, "Apple", "MobileSync", "Backup"), "phone");
    const drives = arr(j.drives).map((d) => ({ label: `${d.letter}${String(d.letter).toUpperCase() === String(sysDrive).toUpperCase() ? " (system drive)" : d.type === 2 ? " (removable)" : ""}`, system: String(d.letter).toUpperCase() === String(sysDrive).toUpperCase(), total: d.size, free: d.free })).filter((d) => d.total > 0);
    if (!drives.length) {
      const s = driveSpace(`${sysDrive}\\`);
      if (s) drives.push({ label: `${sysDrive} (system drive)`, system: true, ...s });
    }
    return { places, drives, cloudRoots: arr(j.oneDrive) };
  }
  if (PLATFORM === "darwin") {
    for (const k of FOLDERS) add(k, LABEL[k], path.join(home, LABEL[k]));
    add("trash", "Trash", path.join(home, ".Trash"), "trash");
    add("cache", "App caches", path.join(home, "Library", "Caches"), "cache");
    add("temp", "Temporary files", os.tmpdir(), "temp");
    add("phone", "iPhone and iPad backups", path.join(home, "Library", "Application Support", "MobileSync", "Backup"), "phone");
    return { places, drives: macDrives(), cloudRoots: [] };
  }
  const xdg = linuxUserDirs(home);
  for (const k of FOLDERS) add(k, LABEL[k], xdg[k] && xdg[k] !== home && xdg[k] !== `${home}/` ? xdg[k] : path.join(home, LABEL[k]));
  add("trash", "Trash", path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), "Trash"), "trash");
  add("cache", "App caches", process.env.XDG_CACHE_HOME || path.join(home, ".cache"), "cache");
  add("temp", "Temporary files", os.tmpdir(), "temp");
  return { places, drives: linuxDrives(home), cloudRoots: [] };
}

// ---------- check_disk --------------------------------------------------------------------------

export async function gatherDisk({ budgetMs = 20000, info = null } = {}) {
  const t0 = Date.now();
  const where = info || (await standardPlaces());
  const deadline = Date.now() + budgetMs;
  const measured = await Promise.all(where.places.map(async (p) => ({ ...p, ...(await measure(p.path, { deadline })) })));
  // Windows keeps phone backups in one of two places; show them as one line.
  const places = [];
  for (const m of measured) {
    const twin = m.kind === "phone" ? places.find((x) => x.kind === "phone") : null;
    if (twin) {
      for (const k of ["bytes", "files", "oldBytes", "unreadable"]) twin[k] += m[k];
      twin.exists = twin.exists || m.exists;
      twin.partial = twin.partial || m.partial;
      twin.denied = twin.denied && m.denied;
    } else places.push(m);
  }
  const inCloud = (p) => where.cloudRoots.some((r) => r && p.toLowerCase().startsWith(String(r).toLowerCase()));
  return {
    platform: PLATFORM,
    seconds: Math.round((Date.now() - t0) / 1000),
    drives: where.drives,
    // The paths were only needed for counting; they are not kept.
    places: places.map(({ path: p, ...rest }) => ({ ...rest, inCloud: inCloud(p) })),
  };
}

const GB = 1024 ** 3;
const DENIED_HELP = {
  darwin: "macOS did not let me look. To allow it: System Settings > Privacy & Security > Files and Folders, find the app you are asking from, and switch this folder on.",
  win32: "Windows did not let me look in this folder.",
  linux: "I am not allowed to look in this folder.",
};
const DENIED_FULL = "macOS keeps this place private. To allow it: System Settings > Privacy & Security > Full Disk Access, and switch on the app you are asking from.";

export function renderDisk(d) {
  const size = (b) => diskSize(b, d.platform);
  const lines = ["Computer Vitals: disk space check", ""];
  lines.push("Drives");
  if (!d.drives.length) lines.push("  I could not read the drives on this computer.");
  for (const v of d.drives) {
    const usedPct = Math.round(100 * (1 - v.free / v.total));
    lines.push(`  ${v.label}: ${size(v.free)} free of ${size(v.total)} (${usedPct}% full)`);
  }
  const shown = d.places.filter((p) => p.exists && (p.denied || p.bytes > 0 || p.kind === "folder"));
  shown.sort((a, b) => Number(a.denied) - Number(b.denied) || b.bytes - a.bytes);
  lines.push("", "Your folders, largest first");
  let total = 0;
  for (const p of shown) {
    if (p.denied) {
      lines.push(`  ${p.label}: ${p.kind === "folder" ? DENIED_HELP[d.platform] : d.platform === "darwin" ? DENIED_FULL : DENIED_HELP[d.platform]}`);
      continue;
    }
    total += p.bytes;
    if (!p.files && !p.partial && !p.unreadable) {
      lines.push(`  ${p.label}: empty`);
      continue;
    }
    const bits = [`${p.partial ? "at least " : ""}${size(p.bytes)}`, `${p.files.toLocaleString("en-US")} file${p.files === 1 ? "" : "s"}`];
    if (p.kind === "folder" && p.oldBytes >= 0.1 * GB) bits.push(`${size(p.oldBytes)} not changed for over a year`);
    if (p.partial) bits.push("only partly counted: it holds more files than I could count in the time");
    if (p.unreadable) bits.push(`${p.unreadable} subfolder${p.unreadable === 1 ? "" : "s"} I could not open`);
    if (p.inCloud) bits.push("inside OneDrive; files kept online-only are counted at full size");
    lines.push(`  ${p.label}: ${bits.join(", ")}`);
  }
  const sys = d.drives.find((v) => v.system);
  if (sys) {
    const used = sys.total - sys.free;
    lines.push(
      "",
      `Together these come to ${size(total)} of the ${size(used)} in use on the system drive. The rest is apps, the system itself, other people's accounts, and anything stored outside these folders. This check does not measure those.`,
    );
  }

  const steps = [];
  const get = (k) => d.places.find((p) => p.key === k && p.exists && !p.denied);
  const trash = d.places.find((p) => p.kind === "trash" && p.exists && !p.denied);
  if (trash && trash.bytes >= 0.5 * GB) steps.push(`Empty the ${trash.label}. That frees ${size(trash.bytes)} at once.`);
  const dl = get("downloads");
  if (dl && dl.oldBytes >= 1 * GB) steps.push(`Look through Downloads: ${size(dl.oldBytes)} there has not been changed for over a year. Old installers and extra copies can usually go.`);
  const phone = d.places.find((p) => p.kind === "phone" && p.exists && !p.denied);
  if (phone && phone.bytes >= 2 * GB) {
    steps.push(
      `Phone and tablet backups take ${size(phone.bytes)}. Delete backups of devices you no longer own: ${d.platform === "darwin" ? "System Settings > General > Storage > iOS Files" : "in the Apple Devices app or iTunes, under Preferences > Devices"}.`,
    );
  }
  const temp = get("temp");
  if (temp && temp.bytes >= 2 * GB) steps.push(`Temporary files take ${size(temp.bytes)}. ${d.platform === "win32" ? "Clear them in Settings > System > Storage > Temporary files." : "Restarting the computer clears most of them."}`);
  const cache = get("cache");
  if (cache && cache.bytes >= 5 * GB) steps.push(`App caches take ${size(cache.bytes)}. Apps rebuild these, so they are safe to lose, but do not delete them by hand: use the storage tool below, or clear the cache from inside the app that owns it (web browsers have a "clear browsing data" option).`);
  const biggest = shown.filter((p) => p.kind === "folder" && !p.denied && p.bytes >= 5 * GB)[0];
  if (biggest) steps.push(`${biggest.label} is your largest folder. Ask me to list the biggest files in ${biggest.label} to see what is worth removing.`);
  steps.push(
    {
      win32: "Open Settings > System > Storage to see what Windows suggests removing, and turn on Storage Sense so it cleans up by itself. Apps you no longer use can be removed under Settings > Apps > Installed apps, sorted by size.",
      darwin: "Open System Settings > General > Storage. It shows what is using space by kind, with recommendations, and lets you remove apps you no longer use.",
      linux: "The \"Disk Usage Analyzer\" app shows everything on the drive as a picture, including what this check does not measure.",
    }[d.platform] || "Remove apps you no longer use.",
  );
  if (sys && sys.free / sys.total < 0.1) steps.push("Move large files you want to keep, such as videos and photos, to an external drive or cloud storage.");
  lines.push("", "What to do");
  steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  lines.push("", `Nothing was deleted or changed. Only sizes were counted; no file names were read into this report. (Took ${d.seconds} s.)`);
  return lines.join("\n");
}

// ---------- find_large_files -----------------------------------------------------------------------

export async function gatherLargeFiles(folder, { budgetMs = 15000, count = 15, info = null } = {}) {
  const key = String(folder || "").toLowerCase().trim();
  if (!FOLDERS.includes(key)) return { ok: false, folder: key };
  const where = info || (await standardPlaces());
  const place = where.places.find((p) => p.key === key);
  if (!place) return { ok: false, folder: key };
  const m = await measure(place.path, { deadline: Date.now() + budgetMs, top: count });
  return { ok: true, platform: PLATFORM, folder: key, label: place.label, ...m };
}

export function age(mtimeMs, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - mtimeMs) / 86400000));
  if (days < 1) return "today";
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

const shorten = (s, max = 72) => (s.length <= max ? s : `${s.slice(0, Math.floor(max / 2) - 2)}...${s.slice(-(Math.ceil(max / 2) - 1))}`);

export function renderLargeFiles(r) {
  if (!r.ok) return `Computer Vitals: biggest files\n\nI can only look in one of these folders: ${FOLDERS.join(", ")}.`;
  const head = `Computer Vitals: biggest files in ${r.label}`;
  if (!r.exists) return `${head}\n\nThis computer has no ${r.label} folder in the usual place.`;
  if (r.denied) return `${head}\n\n${DENIED_HELP[r.platform] || DENIED_HELP.linux}`;
  if (!r.top.length) return `${head}\n\nThe folder is empty.`;
  const size = (b) => diskSize(b, r.platform);
  const lines = [head, ""];
  r.top.forEach((f, i) => {
    lines.push(`${String(i + 1).padStart(2)}. ${size(f.bytes).padStart(8)}  ${shorten(cleanText(f.rel, 400))}${f.bundle ? " (a library or package: one item)" : ""}, last changed ${age(f.mtimeMs)}`);
  });
  const sum = r.top.reduce((a, f) => a + f.bytes, 0);
  lines.push("", `These ${r.top.length} take ${size(sum)} of the ${r.partial ? "at least " : ""}${size(r.bytes)} in ${r.label} (${r.files.toLocaleString("en-US")} files).`);
  if (r.partial) lines.push("The folder is very large, so I stopped counting at the time limit. There may be bigger files I did not reach.");
  if (r.unreadable) lines.push(`${r.unreadable} subfolder${r.unreadable === 1 ? "" : "s"} could not be opened.`);
  lines.push(
    "",
    `Nothing was deleted or changed. To free space, delete the ones you no longer need, then empty the ${r.platform === "win32" ? "Recycle Bin" : "Trash"}. If you are not sure what a file is, ask before deleting it.`,
  );
  return lines.join("\n");
}
