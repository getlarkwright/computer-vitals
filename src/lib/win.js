// Windows facts come from a few fixed PowerShell scripts in src/win/. Each one only reads, takes
// no input, and prints one line of JSON, so the same code works in every display language.
//
// A script is handed to PowerShell as plain text (-Command), where anyone can read it in the
// process list, not as an encoded blob. That is why the scripts contain no double quotes: with
// none in the text, Windows passes it through unchanged. A test checks this.
import fs from "node:fs";

import { run } from "./run.js";

const texts = new Map();

export function winScript(name) {
  if (!texts.has(name)) texts.set(name, fs.readFileSync(new URL(`../win/${name}.ps1`, import.meta.url), "utf8"));
  return texts.get(name);
}

/** The JSON object a script printed, or null when PowerShell is missing, failed or printed something else. */
export function parseWinJson(text) {
  const line = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!line) return null;
  try {
    const v = JSON.parse(line);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

export async function runWinScript(name, { timeoutMs = 30000 } = {}) {
  const r = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", winScript(name)], { timeoutMs });
  return parseWinJson(r.stdout);
}

/** PowerShell prints a one-item list as the item itself; this always gives a list back. */
export const arr = (x) => (Array.isArray(x) ? x : x === null || x === undefined ? [] : [x]);
