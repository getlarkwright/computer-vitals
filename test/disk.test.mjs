// Folder counting, on a small folder tree made for the test, and the two reports built from it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import { measure, gatherDisk, renderDisk, gatherLargeFiles, renderLargeFiles, age, FOLDERS } from "../src/lib/disk.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cv-disk-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const KB = 1024;
const put = (rel, kb, daysOld = 0) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, crypto.randomBytes(kb * KB)); // random, so no filesystem can shrink it
  if (daysOld) {
    const t = (Date.now() - daysOld * 86400000) / 1000;
    fs.utimesSync(full, t, t);
  }
};
put("Downloads/installer.bin", 600, 800);
put("Downloads/holiday.mov", 900, 10);
put("Downloads/notes.txt", 8);
put("Downloads/old/archive.zip", 300, 1200);
put("Pictures/Photos Library.photoslibrary/originals/a.jpg", 400);
put("Pictures/Photos Library.photoslibrary/originals/b.jpg", 500);
put("Pictures/cat.jpg", 100);
fs.mkdirSync(path.join(root, "Music"));
try {
  fs.symlinkSync(path.join(root, "Pictures"), path.join(root, "Downloads", "link-to-pictures"));
} catch {
  /* making links needs extra rights on Windows; the test works without it */
}
// A file's size on disk is rounded up to whole blocks, so allow a little slack per file.
const near = (actual, kb, files) => assert.ok(Math.abs(actual - kb * KB) <= files * 8 * KB, `${actual} is not about ${kb} KB`);

test("a folder is added up: sizes, file count, what is over a year old; links are not followed", async () => {
  const m = await measure(path.join(root, "Downloads"));
  assert.equal(m.exists, true);
  assert.equal(m.denied, false);
  assert.equal(m.partial, false);
  assert.equal(m.files, 4);
  near(m.bytes, 1808, 4);
  near(m.oldBytes, 900, 2);
  assert.deepEqual(m.top, [], "no file names are kept unless they were asked for");
});

test("a missing folder, and running out of time", async () => {
  const none = await measure(path.join(root, "Nope"));
  assert.equal(none.exists, false);
  assert.equal(none.bytes, 0);
  const late = await measure(path.join(root, "Downloads"), { deadline: Date.now() - 1 });
  assert.equal(late.partial, true);
  const capped = await measure(path.join(root, "Downloads"), { maxEntries: 1 });
  assert.equal(capped.partial, true);
});

test("the biggest files, with a photo library counted as one item", async () => {
  const d = await measure(path.join(root, "Downloads"), { top: 2 });
  assert.deepEqual(d.top.map((f) => f.rel), ["holiday.mov", "installer.bin"]);
  const p = await measure(path.join(root, "Pictures"), { top: 5 });
  assert.equal(p.top.length, 2);
  assert.equal(p.top[0].rel, "Photos Library.photoslibrary");
  assert.equal(p.top[0].bundle, true);
  near(p.top[0].bytes, 900, 2);
  assert.equal(p.files, 3);
});

const info = () => ({
  drives: [{ label: "System drive", system: true, total: 500e9, free: 40e9 }],
  cloudRoots: [],
  places: [
    { key: "downloads", label: "Downloads", path: path.join(root, "Downloads"), kind: "folder" },
    { key: "pictures", label: "Pictures", path: path.join(root, "Pictures"), kind: "folder" },
    { key: "music", label: "Music", path: path.join(root, "Music"), kind: "folder" },
    { key: "videos", label: "Videos", path: path.join(root, "Videos"), kind: "folder" },
    { key: "trash", label: "Trash", path: path.join(root, "Pictures"), kind: "trash" },
  ],
});

test("the disk report gives sizes of standard folders and never a file name or a path", async () => {
  const d = await gatherDisk({ info: info() });
  assert.ok(d.places.every((p) => !("path" in p)), "paths are dropped once the counting is done");
  const text = renderDisk(d);
  assert.match(text, /^Computer Vitals: disk space check/);
  assert.match(text, /System drive: .* free of .* \(92% full\)/);
  assert.match(text, /Downloads: .*4 files/);
  assert.match(text, /Music: empty/);
  assert.ok(!/Videos/.test(text), "a folder that does not exist is left out");
  for (const secret of ["installer", "holiday", "archive", "Photos Library", "cat.jpg", root]) assert.ok(!text.includes(secret), `${secret} must not appear`);
  assert.match(text, /Nothing was deleted or changed/);
});

test("the disk advice follows what was found", () => {
  const GB = 1e9;
  const place = (key, label, kind, bytes, extra = {}) => ({ key, label, kind, exists: true, denied: false, bytes, files: 10, oldBytes: 0, partial: false, unreadable: 0, inCloud: false, ...extra });
  const text = renderDisk({
    platform: "darwin",
    seconds: 9,
    drives: [{ label: "Startup disk", system: true, total: 250 * GB, free: 9 * GB }],
    places: [
      place("downloads", "Downloads", "folder", 40 * GB, { oldBytes: 31 * GB }),
      place("documents", "Documents", "folder", 0, { denied: true }),
      place("pictures", "Pictures", "folder", 60 * GB, { partial: true, unreadable: 2 }),
      place("trash", "Trash", "trash", 6 * GB),
      place("phone", "iPhone and iPad backups", "phone", 22 * GB),
      place("cache", "App caches", "cache", 8 * GB),
    ],
  });
  assert.match(text, /Pictures: at least 60 GB, .*only partly counted.*2 subfolders I could not open/);
  assert.match(text, /Downloads: 40 GB, 10 files, 31 GB not changed for over a year/);
  assert.match(text, /Documents: macOS did not let me look\. To allow it: System Settings > Privacy & Security > Files and Folders/);
  assert.match(text, /1\. Empty the Trash\. That frees 6 GB at once\./);
  assert.match(text, /Look through Downloads: 31 GB/);
  assert.match(text, /backups take 22 GB.*iOS Files/);
  assert.match(text, /App caches take 8 GB.*do not delete them by hand/);
  assert.match(text, /Pictures is your largest folder\. Ask me to list the biggest files in Pictures/);
  assert.match(text, /Move large files you want to keep/);
});

test("biggest files: only a folder from the fixed list, and the names are shown on purpose", async () => {
  for (const bad of ["../../etc", "/etc", "C:\\Windows", "", "downloads/../.."]) {
    const r = await gatherLargeFiles(bad, { info: info() });
    assert.equal(r.ok, false);
    assert.match(renderLargeFiles(r), /I can only look in one of these folders: downloads, desktop, documents, pictures, videos, music\./);
  }
  const r = await gatherLargeFiles("Downloads", { info: info(), count: 3 });
  assert.equal(r.ok, true);
  const text = renderLargeFiles(r);
  assert.match(text, /^Computer Vitals: biggest files in Downloads/);
  assert.match(text, / 1\. .*holiday\.mov, last changed 10 days ago/);
  assert.match(text, / 2\. .*installer\.bin, last changed 2 years ago/);
  assert.match(text, / 3\. .*archive\.zip, last changed 3 years ago/);
  assert.ok(!text.includes(root), "only the part of the path inside the folder is shown");
  assert.match(text, /Nothing was deleted or changed/);
  const pics = renderLargeFiles(await gatherLargeFiles("pictures", { info: info() }));
  assert.match(pics, /Photos Library\.photoslibrary \(a library or package: one item\)/);
  assert.match(renderLargeFiles(await gatherLargeFiles("music", { info: info() })), /The folder is empty\./);
  assert.match(renderLargeFiles(await gatherLargeFiles("videos", { info: info() })), /no Videos folder in the usual place/);
  assert.deepEqual(FOLDERS, ["downloads", "desktop", "documents", "pictures", "videos", "music"]);
});

test("ages read naturally", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const ago = (d) => age(now - d * 86400000, now);
  assert.equal(ago(0.2), "today");
  assert.equal(ago(1), "1 day ago");
  assert.equal(ago(45), "45 days ago");
  assert.equal(ago(200), "7 months ago");
  assert.equal(ago(800), "2 years ago");
});
