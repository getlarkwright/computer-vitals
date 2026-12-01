// Starts the few system programs this tool reads from. Each one is looked up at a fixed
// location (never through PATH or a shell) and always gets a fixed argument list, so nothing a
// caller types can turn into a command. Every run has a time limit.
import { execFile } from "node:child_process";
import fs from "node:fs";

const SYS32 = `${process.env.SystemRoot || "C:\\Windows"}\\System32\\`;

const PROGRAMS = {
  // macOS
  ps: { darwin: ["/bin/ps"] },
  sysctl: { darwin: ["/usr/sbin/sysctl"] },
  pmset: { darwin: ["/usr/bin/pmset"] },
  diskutil: { darwin: ["/usr/sbin/diskutil"] },
  system_profiler: { darwin: ["/usr/sbin/system_profiler"] },
  sw_vers: { darwin: ["/usr/bin/sw_vers"] },
  fdesetup: { darwin: ["/usr/bin/fdesetup"] },
  socketfilterfw: { darwin: ["/usr/libexec/ApplicationFirewall/socketfilterfw"] },
  spctl: { darwin: ["/usr/sbin/spctl"] },
  csrutil: { darwin: ["/usr/bin/csrutil"] },
  sysadminctl: { darwin: ["/usr/sbin/sysadminctl"] },
  defaults: { darwin: ["/usr/bin/defaults"] },
  tmutil: { darwin: ["/usr/bin/tmutil"] },
  // Linux
  systemctl: { linux: ["/usr/bin/systemctl", "/bin/systemctl"] },
  // Windows
  powershell: { win32: [`${SYS32}WindowsPowerShell\\v1.0\\powershell.exe`] },
};

const found = new Map();

export function programPath(name, platform = process.platform) {
  const key = `${platform}:${name}`;
  if (!found.has(key)) {
    const list = PROGRAMS[name]?.[platform] || [];
    found.set(key, list.find((p) => fs.existsSync(p)) || null);
  }
  return found.get(key);
}

/**
 * Run a known program. Resolves (never rejects) with
 * { ok, missing, code, stdout, stderr, timedOut }.
 */
export function run(name, args, { timeoutMs = 10000 } = {}) {
  const file = programPath(name);
  if (!file) return Promise.resolve({ ok: false, missing: true, code: null, stdout: "", stderr: "", timedOut: false });
  // English output where the system allows it, so the readers see the words they expect.
  const env = process.platform === "win32" ? process.env : { ...process.env, LC_ALL: "C", LANG: "C" };
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env, encoding: "utf8" },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          missing: false,
          code: err ? (typeof err.code === "number" ? err.code : null) : 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
          timedOut: Boolean(err && err.killed),
        });
      },
    );
    // Nothing is ever typed into these programs; closing their input stops any of them waiting for it.
    child.stdin?.on("error", () => {});
    child.stdin?.end();
  });
}

/** Read a small text file, or null if it is missing or not readable. */
export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
