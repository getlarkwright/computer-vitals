// Startup lists: what Windows and macOS report, turned into names and advice.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { describe, normalizeWinStartup, normalizeMacStartup, renderStartup, optionalCount } from "../src/lib/startup.js";

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("names are cleaned up and well-known ones get advice", () => {
  assert.deepEqual(describe("GoogleChromeAutoLaunch_3CA9013EF4E1A1E9D49FC1791E9B3E17"), { name: "Google Chrome, starting in the background", advice: "optional", titled: true });
  assert.equal(describe("SecurityHealth").advice, "keep");
  assert.equal(describe("OneDrive").advice, "sync");
  assert.equal(describe("LenovoVantageToolbar").name, "Lenovo Vantage Toolbar");
  assert.equal(describe("iTunesHelper").name, "Apple device helper");
  assert.equal(describe("Brother iPSMonitor.lnk").name, "Brother iPSMonitor");
  assert.equal(describe("zoom.updater.login.check").name, "Zoom", "the word login must not be taken for a Logitech driver");
  assert.equal(describe("zoom.updater.login.check").advice, "optional");
  assert.deepEqual(describe("SomethingNobodyKnows"), { name: "Something Nobody Knows", advice: null, titled: false });
});

test("Windows: on and off switches are honored, other people's entries are left out (real shape)", () => {
  const s = normalizeWinStartup(JSON.parse(fx("win-startup.json")));
  assert.equal(s.readable, true);
  const by = Object.fromEntries(s.items.map((x) => [x.name, x]));
  assert.equal(by.OneDrive.enabled, true);
  assert.equal(by.Steam.enabled, true);
  assert.equal(by["Google Chrome, starting in the background"].enabled, true);
  assert.equal(by["Microsoft Edge, starting in the background"].enabled, false, "switched off in Settings");
  assert.equal(by["Printer Status Monitor"].enabled, true, "a Startup-folder shortcut is matched with its .lnk name");
  assert.equal(by["Windows Security icon"].advice, "keep");
  assert.equal(by["Realtek audio (sound driver)"].scope, "everyone");
  assert.equal(by["Intel Graphics Experience"].advice, "keep");
  assert.equal(by["Phone Link"].enabled, false);
  assert.equal(by["Microsoft Teams"].enabled, true);
  assert.equal(by.Spotify.enabled, true, "off as a classic entry but on as a Store app task");
  assert.equal(by.Copilot.enabled, false);
  assert.ok(!by.Discord, "an entry from another person's account is not shown");
  assert.equal(s.items.filter((x) => x.name === "OneDrive").length, 1, "duplicates are merged");
  assert.equal(s.items.filter((x) => x.enabled).length, 9);
  assert.equal(optionalCount(s.items), 6, "system parts and security software are not counted as optional");
  assert.deepEqual(normalizeWinStartup(null), { readable: false, items: [], limits: [] });
});

test("macOS: helper files are grouped by maker, Apple's own and backup copies are skipped", () => {
  const s = normalizeMacStartup([
    { files: ["com.avast.hub.plist", "com.avast.userinit.plist", "us.zoom.updater.login.check.plist", "us.zoom.updater.plist", "com.apple.something.plist"], scope: "everyone" },
    { files: ["com.avast.init.plist", "com.docker.vmnetd.plist", "net.mullvad.daemon.plist"], scope: "everyone" },
    { files: ["com.google.keystone.agent.plist", "com.google.GoogleUpdater.wake.plist", "homebrew.mxcl.ollama.plist", "homebrew.mxcl.ollama.plist.bak-20260725", "org.example.widget.helper.plist", ".DS_Store"], scope: "you" },
  ]);
  const by = Object.fromEntries(s.items.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(by).sort(), ["Avast", "Docker", "Google updater for Chrome", "Mullvad", "Ollama (installed with Homebrew)", "Zoom", "example widget helper"]);
  assert.equal(by.Avast.parts, 3);
  assert.equal(by.Avast.advice, "security");
  assert.equal(by.Zoom.advice, "optional");
  assert.equal(by.Mullvad.advice, "vpn");
  assert.equal(by["Google updater for Chrome"].parts, 2);
  assert.equal(optionalCount(s.items), 6);
  assert.equal(normalizeMacStartup([{ files: null, scope: "you" }]).readable, false);
});

test("the startup report: what starts, what it means, how to turn one off, and what cannot be seen", () => {
  const win = renderStartup({ platform: "win32", ...normalizeWinStartup(JSON.parse(fx("win-startup.json"))) });
  assert.match(win, /^Computer Vitals: startup check\n\n9 programs start by themselves when you sign in\. 5 more are turned off\./);
  assert.match(win, /- OneDrive: Keeps cloud files in sync\./);
  assert.match(win, /- Steam: Only needed if you want it running all the time\. Safe to turn off/);
  assert.match(win, /That is a normal amount\..* 6 of them are things you could turn off/);
  assert.match(win, /Settings > Apps > Startup/);
  assert.match(win, /services and scheduled tasks/);
  assert.match(win, /Nothing was changed\.$/);
  assert.ok(!/\.exe|HKLM|HKCU|S-1-5/.test(win), "no command lines or registry paths");

  const lots = { platform: "win32", readable: true, limits: [], items: Array.from({ length: 12 }, (_, i) => ({ name: `App ${i}`, advice: "optional", enabled: true, scope: "you" })) };
  assert.match(renderStartup(lots), /That is a lot\./);
  const one = { platform: "linux", readable: true, limits: [], items: [{ name: "Dropbox", advice: "sync", enabled: true, scope: "you" }] };
  assert.match(renderStartup(one), /1 program starts by itself when you sign in\./);
  assert.match(renderStartup(one), /1 of them is something you could turn off/);
  const mac = renderStartup({ platform: "darwin", ...normalizeMacStartup([{ files: ["com.avast.hub.plist", "com.avast.init.plist"], scope: "everyone" }]) });
  assert.match(mac, /1 background helper installed by an app starts by itself\./);
  assert.match(mac, /- Avast \(2 background parts\): Security software\. Leave it on\./);
  assert.match(mac, /"Open at Login" are not listed/);
  assert.match(renderStartup({ platform: "win32", readable: false, items: [], limits: [] }), /could not read the list of startup programs/);
});
