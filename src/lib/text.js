// Program names, file names and product names come from this computer's files and from whatever
// is installed or downloaded on it, and they end up in a report that an AI assistant reads. They
// are kept short and on one line, so a file or a program cannot smuggle a paragraph of
// "instructions" into the report through its name.

// Control characters, line and paragraph separators, zero-width and text-direction marks.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g;

/** One line of plain text, trimmed and cut to `max` characters. Never returns null. */
export function cleanText(value, max = 64) {
  const s = String(value ?? "")
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}\u2026` : s;
}
