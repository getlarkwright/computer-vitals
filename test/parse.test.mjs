// The readers, fed recorded output (see test/fixtures/README.md for where each file came from).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  parseMeminfo,
  parsePressure,
  parseProcStat,
  parseStatusMemory,
  parseDiskstats,
  parseMountinfo,
  mountFor,
  parseOsRelease,
  parseDistroCsv,
  parseDesktopEntry,
  parseUpdatesAvailable,
  parseListening,
  parsePs,
  parseMacMemory,
  parsePmset,
  parsePmsetTherm,
  parseDiskutil,
  parseSpPower,
  parseSoftwareUpdate,
  parseInstallHistory,
  parseFileVault,
  parseMacFirewall,
  parseGatekeeper,
  parseSip,
  parseScreenLock,
  parseTimeMachine,
  parseLinuxBattery,
} from "../src/lib/parse.js";
import { parseWinJson, arr, winScript } from "../src/lib/win.js";
import { linuxProcessName } from "../src/lib/gather.js";

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("Linux memory: totals, what is available, swap", () => {
  const m = parseMeminfo(fx("linux-meminfo.txt"));
  assert.ok(m.total > 1024 ** 3);
  assert.ok(m.available > 0 && m.available <= m.total);
  assert.ok(m.swapFree <= m.swapTotal);
  assert.equal(parseMeminfo("nothing useful"), null);
  // Old kernels have no MemAvailable line.
  assert.equal(parseMeminfo("MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n").available, 400 * 1024);
});

test("Linux memory pressure", () => {
  assert.deepEqual(parsePressure(fx("linux-pressure.txt")), { some10: 0.02, full10: 0.02 });
  assert.deepEqual(parsePressure("some avg10=23.50 avg60=4.00 avg300=1.00 total=1\nfull avg10=11.25 avg60=0 avg300=0 total=1\n"), { some10: 23.5, full10: 11.25 });
  assert.equal(parsePressure(""), null);
});

test("Linux process lines: names with spaces and brackets, kernel threads", () => {
  const p = parseProcStat("873658 (cat) R 873615 873658 873615 0 -1 4194304 112 0 1 0 12 7 0 0 20 0 1 0 177423466 8638464 448 18446744073709551615 0 0 0");
  assert.deepEqual(p, { name: "cat", ticks: 19, kernel: false });
  assert.equal(parseProcStat("77 (Web Content) S 1 77 77 0 -1 4194560 5 0 0 0 300 50 0 0 20 0 30 0 99 1 1 1 0 0 0").name, "Web Content");
  assert.equal(parseProcStat("78 (a) b (c)) S 1 78 78 0 -1 4194560 5 0 0 0 1 1 0 0 20 0 1 0 99 1 1 1 0 0 0").name, "a) b (c)");
  assert.equal(parseProcStat("2 (kthreadd) S 0 0 0 0 -1 2129984 0 0 0 0 0 247 0 0 20 0 1 0 97 0 0 18446744073709551615 0 0 0").kernel, true);
  assert.equal(parseProcStat("garbage"), null);
  assert.equal(parseStatusMemory("VmRSS:\t    7448 kB\nRssAnon:\t    1856 kB\nRssFile:\t    5592 kB\n"), 1856 * 1024);
  assert.equal(parseStatusMemory("VmRSS:\t    7448 kB\n"), 7448 * 1024);
  assert.equal(parseStatusMemory("Name:\tkthreadd\n"), 0);
});

test("Linux process names: the program file wins over a thread name, a chosen title wins over a runtime", () => {
  assert.equal(linuxProcessName("MainThread", "/usr/bin/node"), "Node.js programs");
  assert.equal(linuxProcessName("Web Content", "/usr/lib/firefox/firefox"), "firefox");
  assert.equal(linuxProcessName("python3", "/usr/bin/python3.12"), "Python programs");
  assert.equal(linuxProcessName("my-tool start", "/usr/bin/node"), "my-tool");
  assert.equal(linuxProcessName("chrome", "/opt/google/chrome/chrome (deleted)"), "chrome");
  assert.equal(linuxProcessName("sshd", null), "sshd");
});

test("Linux disks: busy time per device and which filesystem a path is on", () => {
  const d = parseDiskstats(fx("linux-diskstats.txt"));
  assert.equal(d.get("sda"), 9403425);
  assert.equal(d.get("sr0"), 0);
  const mounts = parseMountinfo(fx("linux-mountinfo.txt"));
  assert.deepEqual(mountFor(mounts, "/"), { majmin: "8:2", mount: "/", fstype: "ext4", source: "/dev/sda2" });
  assert.equal(mountFor(mounts, "/home/someone/Downloads").mount, "/");
  assert.equal(mountFor(mounts, "/boot/efi/EFI").mount, "/boot/efi");
  assert.equal(mounts.find((m) => m.fstype === "exfat").mount, "/media/someone/My Passport", "escaped spaces are read back");
});

test("Linux release facts", () => {
  const rel = parseOsRelease(fx("linux-os-release.txt"));
  assert.equal(rel.PRETTY_NAME, "Ubuntu 24.04.5 LTS");
  assert.equal(rel.VERSION_ID, "24.04");
  assert.deepEqual(parseDistroCsv(fx("linux-distro-ubuntu.csv"), "24.04"), { eol: "2029-05-31", eolEsm: "2034-04-25" });
  assert.deepEqual(parseDistroCsv(fx("linux-distro-ubuntu.csv"), "25.10"), { eol: "2026-07-09", eolEsm: null });
  assert.equal(parseDistroCsv(fx("linux-distro-ubuntu.csv"), "99.04"), null);
  assert.deepEqual(parseUpdatesAvailable(fx("linux-updates-available.txt")), { updates: 54, security: 1 });
  assert.equal(parseUpdatesAvailable(""), null);
});

test("Linux autostart entries and listening ports", () => {
  assert.deepEqual(parseDesktopEntry(fx("linux-autostart.desktop")), { name: "Dropbox", enabled: false });
  assert.deepEqual(parseDesktopEntry("[Desktop Entry]\nName=Thing\nHidden=true\n"), { name: "Thing", enabled: false });
  assert.deepEqual(parseDesktopEntry("[Desktop Entry]\nName=Thing\n"), { name: "Thing", enabled: true });
  // Only ports open to other devices count; loopback-only listeners and ordinary connections do not.
  assert.deepEqual([...parseListening(fx("linux-proc-net-tcp.txt"))], [22]);
  assert.deepEqual([...parseListening(fx("linux-proc-net-tcp6.txt"))], [3389]);
});

test("Linux battery wear", () => {
  const b = parseLinuxBattery({ energy_full: "38000000\n", energy_full_design: "50000000\n", cycle_count: "412\n", capacity: "77\n", status: "Discharging\n" });
  assert.deepEqual(b, { present: true, healthPct: 76, cycles: 412, percent: 77, onBattery: true, condition: null });
  assert.equal(parseLinuxBattery({ charge_full: "3000", charge_full_design: "3000", status: "Charging" }).healthPct, 100);
  assert.equal(parseLinuxBattery({ status: "Full" }).healthPct, null);
});

test("macOS process list (real paths)", () => {
  const p = parsePs(fx("mac-ps.txt"));
  assert.equal(p.length, 20);
  assert.deepEqual(p[1], { pid: 605, cpu: 28.9, mem: 62672 * 1024, name: "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer" });
  assert.equal(p.find((x) => x.pid === 4625).name.endsWith("Google Chrome Helper (Renderer)"), true);
  assert.equal(p.find((x) => x.pid === 0).name, "kernel_task");
  assert.equal(parsePs("  12  3,5  100 /bin/x\n")[0].cpu, 3.5, "a comma as the decimal mark is accepted");
});

test("macOS memory pressure and swap (real values from a Mac under pressure)", () => {
  const m = parseMacMemory(fx("mac-sysctl-memory.txt"));
  assert.equal(m.pressureLevel, 2);
  assert.equal(m.freePct, 33);
  assert.equal(Math.round(m.swapUsed / 1024 ** 2), 11785);
  assert.equal(Math.round(m.swapTotal / 1024 ** 3), 13);
  assert.deepEqual(parseMacMemory(""), { pressureLevel: null, freePct: null, swapTotal: null, swapUsed: null });
});

test("macOS power settings and heat limits", () => {
  assert.deepEqual(parsePmset(fx("mac-pmset.txt")), { lowPower: false });
  assert.deepEqual(parsePmset(fx("mac-pmset.txt").replace("lowpowermode         0", "lowpowermode         1")), { lowPower: true });
  assert.deepEqual(parsePmset("System-wide power settings:\n sleep 0\n"), { lowPower: null }, "a desktop Mac has no such line");
  assert.deepEqual(parsePmsetTherm(fx("mac-pmset-therm.txt")), { speedLimit: null });
  assert.deepEqual(parsePmsetTherm(fx("mac-pmset-therm-intel.txt")), { speedLimit: 62 });
});

test("macOS drive and battery (real report, serial numbers removed and never read)", () => {
  assert.deepEqual(parseDiskutil(fx("mac-diskutil.txt")), { solidState: true, health: "ok" });
  assert.deepEqual(parseDiskutil("   Solid State:               No\n   SMART Status:              Failing\n"), { solidState: false, health: "failing" });
  assert.deepEqual(parseDiskutil("   SMART Status:              Not Supported\n"), { solidState: null, health: null });
  const b = parseSpPower(fx("mac-sppower.json"));
  assert.deepEqual(b, { present: true, cycles: 210, condition: "Good", healthPct: 91, percent: 80, onBattery: false, lowPower: false });
  assert.ok(!JSON.stringify(b).includes("XXXX"), "the serial number field is not carried along");
  assert.deepEqual(parseSpPower('{"SPPowerDataType":[{"_name":"sppower_information"}]}'), { present: false }, "a desktop Mac");
  assert.deepEqual(parseSpPower("not json"), { present: false });
});

test("macOS update settings: nothing waiting, and two waiting with automatic install off", () => {
  const a = parseSoftwareUpdate(fx("mac-softwareupdate.txt"));
  assert.deepEqual(a, { autoCheck: null, autoDownload: true, autoInstallOS: true, criticalInstall: true, pending: [], lastInstall: "2026-11-11" });
  const b = parseSoftwareUpdate(fx("mac-softwareupdate-pending.txt"));
  assert.deepEqual(b.pending, ["macOS Golden Gate 27.2.1", "Command Line Tools for Xcode"]);
  assert.equal(b.autoInstallOS, false);
  assert.equal(parseSoftwareUpdate("Domain /Library/Preferences/com.apple.SoftwareUpdate does not exist"), null);
  assert.equal(parseInstallHistory(fx("mac-install-history.xml")), "2026-11-11", "the newest macOS update, not the newer malware-definition one");
  assert.equal(parseInstallHistory(""), null);
});

test("macOS safety settings (the exact lines the tools print)", () => {
  assert.equal(parseFileVault("FileVault is On.\n"), true);
  assert.equal(parseFileVault("FileVault is Off.\n"), false);
  assert.equal(parseFileVault(""), null);
  assert.equal(parseMacFirewall("Firewall is enabled. (State = 1)\n"), true);
  assert.equal(parseMacFirewall("Firewall is disabled. (State = 0)\n"), false);
  assert.equal(parseMacFirewall("Firewall is set to block all non-essential incoming connections. (State = 2)\n"), true);
  assert.equal(parseMacFirewall(""), null);
  assert.equal(parseGatekeeper("assessments enabled\n"), true);
  assert.equal(parseGatekeeper("assessments disabled\n"), false);
  assert.equal(parseSip("System Integrity Protection status: enabled.\n"), true);
  assert.equal(parseSip("System Integrity Protection status: disabled.\n"), false);
  assert.deepEqual(parseScreenLock("2026-12-01 00:13:36.622 sysadminctl[90657:29568351] screenLock delay is immediate\n"), { on: true, delaySec: 0 });
  assert.deepEqual(parseScreenLock("2026-12-01 00:13:36.622 sysadminctl[1:2] screenLock delay is 300 seconds\n"), { on: true, delaySec: 300 });
  assert.deepEqual(parseScreenLock("sysadminctl[1:2] screenLock is off\n"), { on: false, delaySec: null });
  assert.deepEqual(parseScreenLock(""), { on: null, delaySec: null });
  assert.deepEqual(parseTimeMachine("tmutil: No destinations configured.\n"), { configured: false });
  assert.deepEqual(parseTimeMachine("====================================================\nName          : Backup\nKind          : Local\nID            : 0000\n"), { configured: true });
  assert.deepEqual(parseTimeMachine(""), { configured: null });
});

test("Windows script output: the JSON line is found among other lines, and lists stay lists", () => {
  assert.deepEqual(parseWinJson('#< CLIXML\r\n{"a":1,"b":[1,2]}\r\n'), { a: 1, b: [1, 2] });
  assert.equal(parseWinJson("Access is denied."), null);
  assert.equal(parseWinJson('{"broken":'), null);
  assert.equal(parseWinJson(""), null);
  assert.deepEqual(arr({ x: 1 }), [{ x: 1 }], "PowerShell prints a one-item list as the item itself");
  assert.deepEqual(arr(null), []);
  assert.deepEqual(arr([1, 2]), [1, 2]);
});

test("the Windows scripts can be passed as plain text: no double quotes, and well under the length limit", () => {
  for (const name of ["computer", "startup", "safety", "folders"]) {
    const text = winScript(name);
    assert.ok(!text.includes('"'), `${name}.ps1 must not contain double quotes`);
    assert.ok(text.length < 20000, `${name}.ps1 is too long for a command line`);
    assert.ok(!/Set-|Remove-|New-Item|Out-File|Stop-|Start-Process|Invoke-WebRequest|Invoke-Expression|\biex\b/i.test(text.replace(/Set-StrictMode/g, "")), `${name}.ps1 must only read`);
    assert.match(text, /ConvertTo-Json/);
  }
});
