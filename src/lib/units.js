// Sizes in the units each system shows its own users, so the numbers match what they see.
// Memory is always counted in steps of 1024 ("16 GB of memory"). Disk space is counted in steps
// of 1024 on Windows and steps of 1000 on macOS and Linux, the same as Explorer, Finder and Files.

function format(bytes, k) {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "?";
  const gb = bytes / k ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  if (gb >= 1) return `${Math.round(gb * 10) / 10} GB`;
  const mb = bytes / k ** 2;
  if (mb >= 1) return `${Math.round(mb)} MB`;
  return bytes > 0 ? "under 1 MB" : "0 MB";
}

export const memSize = (bytes) => format(bytes, 1024);
export const diskSize = (bytes, platform = process.platform) => format(bytes, platform === "win32" ? 1024 : 1000);
