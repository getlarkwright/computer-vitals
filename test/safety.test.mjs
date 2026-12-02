// The safety check: Windows facts from the script's JSON, the dated support list, and the judging.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { productState, normalizeWinSafety, macSupport, linuxSupport, assess, renderSafety, monthYear, SUPPORT } from "../src/lib/safety.js";
import { parseOsRelease } from "../src/lib/parse.js";

const fx = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const TODAY = "2026-12-01";
const winJson = () => JSON.parse(fx("win-safety.json"));
const win = (over = {}) => normalizeWinSafety({ ...winJson(), ...over }, { today: TODAY });
const texts = (f, level) => assess(f).findings.filter((x) => !level || x.level === level).map((x) => x.text).join(" | ");

test("Windows: when WMI does not answer, the settings it can still read are kept and the gap is said", () => {
  const f = win({ wmi: false, firewallProducts: null, antivirus: null, defender: null, lastUpdate: null, sharedFolders: null, networkCategory: null, laptop: null });
  assert.equal(f.wmiRefused, true);
  const all = texts(f);
  assert.match(all, /The firewall is on/, "read from the registry, no WMI needed");
  assert.match(all, /Windows did not answer some of my questions \(its management service, WMI/);
  assert.equal(win().wmiRefused, false);
  assert.ok(!/Windows did not answer/.test(texts(win())));
});

test("Windows Security Center state numbers (real values from a laptop)", () => {
  assert.deepEqual(productState(397568), { on: true, upToDate: true }, "Windows Defender, running");
  assert.deepEqual(productState(3424256), { on: false, upToDate: true }, "an expired third-party trial");
  assert.deepEqual(productState(262144), { on: false, upToDate: true });
  assert.deepEqual(productState(397584), { on: true, upToDate: false }, "running with old definitions");
  assert.deepEqual(productState(undefined), { on: null, upToDate: null });
});

test("a real Windows 11 laptop: Defender on, an expired trial beside it, Remote Desktop and SSH on", () => {
  const f = win();
  assert.equal(f.osName, "Windows 11 25H2");
  assert.deepEqual(f.support, { state: "ok", until: "2027-10-12", version: "25H2" });
  assert.equal(f.firewall.on, true);
  assert.equal(f.encryption.state, null, "an unclear BitLocker answer is not turned into yes or no");
  assert.equal(f.updates.daysSince, 19);
  const a = assess(f);
  const all = a.findings.map((x) => `${x.level}: ${x.text}`).join("\n");
  assert.match(all, /ok: The firewall is on\./);
  assert.match(all, /ok: Windows 11 25H2 still gets security updates until October 2027\./);
  assert.match(all, /ok: Antivirus is on and up to date \(Windows Defender\)\./);
  assert.match(all, /note: McAfee is installed but not running, often an expired trial/);
  assert.match(all, /note: I could not tell whether disk encryption is on\./);
  assert.match(all, /note: Remote Desktop is turned on\./);
  assert.match(all, /note: An SSH server \(remote command line\) is turned on\./);
  assert.match(all, /warning: I could not see a backup\. A cloud folder is set up on this computer, but your Documents folder is not inside it\. That does not prove there is none/);
  assert.ok(!a.findings.some((x) => x.level === "problem"));
});

test("Windows versions against Microsoft's dates", () => {
  const ten = win({ version: { display: "22H2", build: "19045", ubr: 1, edition: "Core", type: "Client" }, lastUpdate: "2025-10-14" });
  assert.equal(ten.osName, "Windows 10 22H2");
  assert.equal(ten.support.state, "ended");
  assert.match(texts(ten, "problem"), /Windows 10, which stopped getting normal security updates in October 2025\. Unless this PC is enrolled in Microsoft's Extended Security Updates \(available until October 2027\)/);
  // Still receiving updates in the last two months: it looks enrolled, so a warning, not a problem.
  const esu = win({ version: { display: "22H2", build: "19045", edition: "Professional", type: "Client" }, lastUpdate: "2026-11-11" });
  assert.match(texts(esu, "warning"), /looks enrolled in Microsoft's Extended Security Updates, which run until October 2027/);
  assert.ok(!/Windows 10/.test(texts(esu, "problem")));

  const old11 = win({ version: { display: "24H2", build: "26100", edition: "Core", type: "Client" } });
  assert.deepEqual(old11.support, { state: "version-ended", ended: "2026-10-13", version: "24H2" });
  assert.match(texts(old11, "problem"), /This version of Windows 11 \(24H2\) stopped getting security updates in October 2026\. A newer version is free\./);
  assert.ok(assess(old11).steps.some((s) => /Settings > Windows Update/.test(s)));

  assert.equal(win({ version: { display: "26H2", build: "28000", edition: "Core", type: "Client" } }).support.until, "2028-10-10");
  assert.equal(win({ version: { display: "27H2", build: "29000", edition: "Core", type: "Client" } }).support.newerThanTable, true);
  assert.equal(win({ version: { display: "25H2", build: "26200", edition: "Enterprise", type: "Client" } }).support.state, "unjudged");
  assert.equal(win({ version: { display: "24H2", build: "26100", edition: "ServerStandard", type: "Server" } }).support.state, "unjudged");
  assert.match(texts(win({ version: { display: "25H2", build: "26200", edition: "Education", type: "Client" } }), "note"), /work or school edition/);
});

test("Windows settings that are wrong are called out, each with a way to fix it", () => {
  const bad = win({
    firewall: { domain: 1, private: 0, public: 1 },
    firewallProducts: null,
    antivirus: [{ name: "Windows Defender", state: 393472 }],
    defender: { enabled: false, realtime: false, signatureAgeDays: 40 },
    bitlocker: 2,
    autoLogon: "1",
    uac: 0,
    pausedUntil: "2026-12-20T10:00:00Z",
    lastUpdate: "2026-06-01",
    sharedFolders: 2,
    backup: { oneDrive: true, documentsInOneDrive: true, dropbox: false, iCloudDrive: false },
  });
  const a = assess(bad);
  const all = a.findings.map((x) => `${x.level}: ${x.text}`).join("\n");
  assert.match(all, /problem: The firewall is off, or off for some kinds of network\./);
  assert.match(all, /problem: No antivirus is switched on\./);
  assert.match(all, /warning: Disk encryption is off\..*This matters most on a laptop\./);
  assert.match(all, /warning: This computer signs in by itself without asking for a password\./);
  assert.match(all, /warning: User Account Control is off/);
  assert.match(all, /warning: Updates are paused until 2026-12-20\./);
  assert.match(all, /warning: The last system update was installed 183 days ago\./);
  assert.match(all, /note: File sharing \(2 shared folders\) is turned on\./);
  assert.match(all, /note: Your Documents folder is kept in OneDrive\. That protects those files if the computer dies, but it is not a full backup/);
  assert.ok(a.steps.length >= 7);
  assert.ok(a.steps.every((s) => /Settings|search for|netplwiz|Windows Security|File History/.test(s)), a.steps.join("\n"));

  assert.equal(win({ bitlocker: 1 }).encryption.state, "on");
  assert.equal(win({ bitlocker: 5 }).encryption.state, "suspended");
  assert.match(texts(win({ bitlocker: 5 }), "warning"), /paused \(suspended\)/);
  assert.equal(win({ antivirus: [{ name: "Windows Defender", state: 397584 }] }).malware.products[0].upToDate, false);
  assert.match(texts(win({ antivirus: [{ name: "Windows Defender", state: 397584 }] }), "warning"), /virus definitions are out of date/);
  // The security center is missing (Windows Server): say so instead of claiming there is no antivirus.
  assert.match(texts(win({ antivirus: null, defender: null }), "note"), /could not tell whether antivirus is on/);
  assert.equal(normalizeWinSafety(null), null);
});

test("macOS versions against Apple's security releases page", () => {
  assert.deepEqual(macSupport("27.2.1"), { state: "ok", version: "27.2.1", latest: "27.2.1", behind: false });
  assert.equal(macSupport("27.1").behind, true);
  assert.equal(macSupport("15.8.3").behind, false);
  assert.equal(macSupport("26.7").behind, true);
  assert.deepEqual(macSupport("14.8.9"), { state: "ended", version: "14.8.9", apple: true });
  assert.equal(macSupport("28.0").newerThanTable, true);
  assert.equal(macSupport("").state, null);
  const mac = (version, over = {}) => ({
    platform: "darwin", today: TODAY, laptop: null, osName: `macOS ${version}`,
    firewall: { on: true }, encryption: { state: "on", name: "FileVault" }, support: macSupport(version),
    updates: { lastInstall: "2026-11-11", daysSince: 20, pending: [] }, malware: { builtIn: true, gatekeeper: true, sip: true },
    login: { autoLogin: false, screenLock: { on: true, delaySec: 0 } }, remote: [], remoteKnown: true, backup: { seen: "A Time Machine backup drive is set up" }, ...over,
  });
  const fine = assess(mac("27.2.1"));
  assert.ok(fine.findings.every((x) => x.level === "ok"), JSON.stringify(fine.findings.filter((x) => x.level !== "ok")));
  assert.equal(fine.steps.length, 0);
  assert.match(texts(mac("14.8.9"), "problem"), /This Mac runs macOS 14\.8\.9\. Apple's newest security updates \(November 2026\) were only for macOS 27, 26, 15, so this version is very likely no longer being fixed\. Apple does not announce end dates\./);
  assert.match(texts(mac("27.1"), "warning"), /A newer update exists for this Mac: at least macOS 27\.2\.1 \(November 2026\)\. This Mac has 27\.1\./);
  const loose = assess(mac("27.2.1", { firewall: { on: false }, encryption: { state: "off", name: "FileVault" }, malware: { gatekeeper: false, sip: false }, login: { autoLogin: true, screenLock: { on: false } }, updates: { daysSince: 3, pending: ["macOS Golden Gate 27.3"], autoPartly: true }, backup: { seen: null }, remote: [{ what: "Screen Sharing or Remote Management", off: "System Settings > General > Sharing" }] }));
  const all = loose.findings.map((x) => `${x.level}: ${x.text}`).join("\n");
  assert.match(all, /warning: The macOS firewall is off/);
  assert.match(all, /warning: Disk encryption is off/);
  assert.match(all, /warning: Gatekeeper is off/);
  assert.match(all, /warning: System Integrity Protection is off/);
  assert.match(all, /warning: This computer signs in by itself/);
  assert.match(all, /warning: The screen does not lock/);
  assert.match(all, /warning: Updates are waiting to be installed: macOS Golden Gate 27\.3\./);
  assert.match(all, /warning: I could not see a backup\. That does not prove there is none/);
  assert.match(all, /note: Screen Sharing or Remote Management is turned on/);
  assert.ok(loose.steps.some((s) => /FileVault/.test(s)) && loose.steps.some((s) => /Time Machine/.test(s)));
});

test("Linux versions from the system's own release list", () => {
  const rel = parseOsRelease(fx("linux-os-release.txt"));
  const csv = fx("linux-distro-ubuntu.csv");
  assert.deepEqual(linuxSupport(rel, csv, TODAY), { state: "ok", until: "2029-05-31" });
  assert.deepEqual(linuxSupport({ ...rel, VERSION_ID: "25.10" }, csv, TODAY), { state: "ended", ended: "2026-07-09", extendedEnd: null, extendedName: "Ubuntu Pro" });
  assert.deepEqual(linuxSupport({ ...rel, VERSION_ID: "20.04" }, csv, TODAY), { state: "ended", ended: "2025-05-29", extendedEnd: "2030-04-23", extendedName: "Ubuntu Pro" });
  assert.deepEqual(linuxSupport({ ID: "fedora", VERSION_ID: "43", SUPPORT_END: "2026-12-02" }, null, TODAY), { state: "ok", until: "2026-12-02" });
  assert.equal(linuxSupport({ ID: "fedora", VERSION_ID: "41", SUPPORT_END: "2025-11-19" }, null, TODAY).state, "ended");
  assert.deepEqual(linuxSupport({ ID: "arch" }, null, TODAY), { state: null });
  const f = { platform: "linux", today: TODAY, osName: "Ubuntu 20.04.6 LTS", firewall: { on: null, linux: true }, encryption: { state: "on", name: "Disk encryption (LUKS)" }, support: linuxSupport({ ...rel, VERSION_ID: "20.04" }, csv, TODAY), updates: { daysSince: 2, pending: ["3 security updates"], restartNeeded: true }, malware: null, login: { autoLogin: null }, remote: [], remoteKnown: true, backup: { seen: null } };
  const all = assess(f).findings.map((x) => `${x.level}: ${x.text}`).join("\n");
  assert.match(all, /problem: This version of the system stopped getting security updates in May 2025\. Paid or sign-up extended updates \(Ubuntu Pro\) run until April 2030\./);
  assert.match(all, /note: I could not see a firewall turned on\./);
  assert.match(all, /warning: Updates are waiting to be installed: 3 security updates\./);
  assert.match(all, /note: A restart is needed to finish installing updates\./);
});

test("the safety report: a summary, the findings in order of importance, and what this check is not", () => {
  const text = renderSafety(win());
  assert.match(text, /^Computer Vitals: safety check \(Windows 11 25H2\)\n\nSummary: 1 worth fixing, 4 to know about, 5 fine\./);
  assert.ok(text.indexOf("[warning]") < text.indexOf("[note]") && text.indexOf("[note]") < text.indexOf("[ok]"));
  assert.match(text, /It is not a virus scan: it does not look inside files, and it cannot tell whether this computer is already infected\./);
  assert.ok(text.endsWith(`as of ${SUPPORT.asOf}.`), "the date the support facts were checked");
  assert.match(renderSafety({ platform: "win32", failed: true, osName: "Windows" }), /could not read this computer's security settings/);
  assert.ok(!text.includes("—"));
});

test("the bundled dates are well formed and carry their own date and sources", () => {
  assert.match(SUPPORT.asOf, /^\d{4}-\d{2}-\d{2}$/);
  const w = SUPPORT.windows;
  assert.equal(w.windows10End, "2025-10-14");
  assert.equal(w.windows10ExtendedEnd, "2027-10-12");
  const ends = Object.values(w.windows11);
  assert.ok(ends.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
  assert.deepEqual([...ends].sort(), ends, "versions are listed oldest first, which the code relies on");
  assert.ok(w.sources.every((u) => /^https:\/\/(learn|support|www)\.microsoft\.com\//.test(u)), "Microsoft's own pages only");
  assert.ok(SUPPORT.macos.sources.every((u) => u.startsWith("https://support.apple.com/")));
  assert.ok(Object.entries(SUPPORT.macos.supported).every(([major, row]) => row.latest.startsWith(`${major}.`)));
  assert.equal(monthYear("2027-10-12"), "October 2027");
});
