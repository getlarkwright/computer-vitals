# Recorded output the readers are tested against

- `linux-*`: real captures from an Ubuntu 24.04 machine. Addresses in the network file are loopback
  or "any" only.
- `mac-*`: real captures from a MacBook (Apple silicon, macOS 27), with serial numbers, device
  names, volume names and identifiers replaced. `mac-ps.txt` keeps real system program paths but
  the list of apps was cut down to common ones. `mac-pmset-therm-intel.txt` and the
  `RecommendedUpdates` block in `mac-softwareupdate-pending.txt` follow Apple's documented output,
  because the captured Mac had neither heat limiting nor a waiting update.
- `win-*.json`: the real shape printed by the scripts in `src/win/` on a Windows 11 25H2 laptop.
  The lists of running programs and startup programs were replaced with common ones.
