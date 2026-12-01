# Computer Vitals

[![getlarkwright/computer-vitals MCP server](https://glama.ai/mcp/servers/getlarkwright/computer-vitals/badges/score.svg)](https://glama.ai/mcp/servers/getlarkwright/computer-vitals)

Ask your AI assistant "why is my computer slow?" and get a real answer.

Computer Vitals is an [MCP](https://modelcontextprotocol.io) server. It takes a few quick readings on
your own computer and tells you, in plain words, what is holding it back:

- a **disk** that is nearly full, old and slow, or failing
- **memory** that has run out
- **one program** hogging the processor, or background work such as a virus scan or an update
- **heat**, a **battery-saving mode**, or a **restart** that is long overdue
- too many programs **starting by themselves**

Then it says what to do about it. It can also show what is filling the disk, list what starts with the
computer, and check the basic **safety settings**: firewall, disk encryption, updates, antivirus, backup.

It only looks. It changes no settings, deletes nothing, needs no admin password, and sends nothing to
anyone, not even to the internet.

For a slow *internet connection*, see its sibling, [Home Net Doctor](https://github.com/getlarkwright/home-net-doctor).

## What you can ask

- "Why is my computer so slow?"
- "My laptop fan is loud and everything is laggy. What's going on?"
- "What is using up my disk space?"
- "What are the biggest files in my Downloads folder?"
- "What starts when I turn my computer on?"
- "Is my computer safe?"
- "Does this computer still get security updates?"

## What you get back

An example (made up for this page): a Windows laptop with 8 GB of memory and a lot of browser tabs open.

```text
Verdict: The computer has run out of memory: more is open than it has room for.

What I found
[problem] Memory is full: only 307 MB of 7.8 GB is available. When memory runs out, the computer uses the disk as overflow, which is far slower. The biggest users you could close: Google Chrome 4.4 GB; Microsoft Teams 1.1 GB.
[warning] This computer has been running for 23 days without a restart. Shutting down does not count on this PC: Windows only half-closes when you choose Shut down (a feature called Fast Startup), so problems carry over. Only Restart clears them.
[note]    Google Chrome is using 17% of the processor, in 38 processes. Every open tab and every extension uses memory and some processor time. Close the tabs you are not using, and remove extensions you do not need.
[ok]      The processor has plenty to spare: 31% busy during the check.
[ok]      There is enough free space: 41 GB free of 237 GB on the system drive (83% full).
[ok]      The system drive is a solid-state drive (SSD) and reports good health.
[ok]      7 optional programs start by themselves at sign-in. That is a normal amount.

What to do
1. Close what you are not using, starting with the biggest: Google Chrome, 4.4 GB; Microsoft Teams, 1.1 GB.
2. Close web browser tabs you are not using. Each one uses memory.
3. Restart the computer: Start > Power > Restart. Use Restart, not Shut down: on Windows only Restart gives a completely fresh start.
4. If this happens often with only a few things open, this computer needs more memory for the way you use it. A repair shop can say whether more can be added; on many thin laptops and recent Macs it cannot.
5. If the computer is only slow some of the time, run this check again while it is slow.
```

Your assistant turns this into a normal answer. The full report also ends with the raw measurements, for
whoever helps you with the computer.

## Install

**Claude Desktop, the easy way:** download `computer-vitals-0.1.0.mcpb` from the
[latest release](https://github.com/getlarkwright/computer-vitals/releases/latest) and open it. Nothing
else to install.

For everything else you need [Node.js](https://nodejs.org) 20 or newer.

**Claude Code**

```bash
claude mcp add computer-vitals -- npx -y computer-vitals@0.1.0
```

**Cursor, VS Code and other MCP apps**: add this to the app's MCP settings:

```json
{
  "mcpServers": {
    "computer-vitals": {
      "command": "npx",
      "args": ["-y", "computer-vitals@0.1.0"]
    }
  }
}
```

**Without an AI app**, in a terminal:

```bash
npx -y computer-vitals@0.1.0 check            # why is this computer slow? about 5 seconds
npx -y computer-vitals@0.1.0 disk             # what is using the disk space? up to 20 seconds
npx -y computer-vitals@0.1.0 files downloads  # the biggest files in one standard folder
npx -y computer-vitals@0.1.0 startup          # what starts with the computer?
npx -y computer-vitals@0.1.0 safety           # is this computer safe?
```

## The five tools

| Tool | What it does | Time |
| --- | --- | --- |
| `check_computer` | How busy the processor is and which programs are using it, memory, free space and health of the system drive, heat, battery-saving modes, time since the last restart, battery wear, startup programs. Gives one verdict and steps. Well-known background programs (virus scans, updates, file indexing, cloud sync) are explained: what it is, whether it is normal, whether it ends by itself. | about 5 s |
| `check_disk` | Free space on each drive, then the size of your standard folders: Downloads, Desktop, Documents, Pictures, Videos, Music, Trash or Recycle Bin, temporary files, app caches, phone backups. Says how much has not been touched for over a year. Sizes only, no file names. | up to 20 s |
| `find_large_files` | The 15 biggest files in **one** standard folder that you name (Downloads, Desktop, Documents, Pictures, Videos or Music), with size and age. This one does share file names with your AI app. | up to 15 s |
| `check_startup` | What starts by itself with the computer, which entries are turned on, what the well-known ones are for, and where to turn one off. | a few s |
| `check_safety` | Firewall, disk encryption, whether this version of Windows, macOS or Linux still gets security updates, how recently it was updated, antivirus and built-in protections, automatic login and screen lock, whether a backup can be seen, and remote-access features that are turned on. | a few s |

It works on Windows, macOS and Linux.

## Safety and privacy

- **Read-only.** It never changes a setting, never ends a program, and never deletes, moves or opens a
  file. Files are only counted (size and date).
- **No admin rights.** Everything runs as you.
- **Nothing leaves the computer.** No telemetry, and no internet connection at all: the only network use
  is the safety check asking this computer itself whether a few remote-access ports are open.
- **No names of people or machines.** Reports never include the computer's name, user names, serial
  numbers or network addresses.
- **Program names are shared; file names are not, unless you ask.** `check_computer` and `check_startup`
  name the programs that are running or starting, because that is the point. `check_disk` reports sizes
  of standard folders only. File names appear only in `find_large_files`, and only for one folder picked
  from a fixed list. No tool accepts a folder path.
- **Names stay names.** Program, file and product names are cut to one short line before they go into a
  report, so a downloaded file or an installed program can't slip a paragraph of text into what your
  assistant reads.
- **No shell.** It starts a few built-in system programs from fixed locations with fixed arguments. On
  Windows these are four short PowerShell scripts in [`src/win`](src/win) that only read and take no
  input. They are passed as plain text, not as an encoded command, so anyone can see what runs.
- **Dated facts carry their date.** Which versions of Windows and macOS still get security updates is a
  small list bundled with each version ([`src/data/os-support.json`](src/data/os-support.json)), taken
  from Microsoft's lifecycle pages and Apple's security releases page. The report says how old the list
  is. On Linux the system's own release list is used.

## What it can't do

- **It is one look, a few seconds long.** If the computer is only slow now and then, run the check while
  it is slow.
- **It is not a virus scan.** `check_safety` reads settings. It does not look inside files and cannot
  tell whether a computer is already infected.
- **It does not fix anything.** It tells you what to do; you (or your assistant, with other tools) do it.
- **A backup it does not know is invisible.** It sees Time Machine, and Documents folders kept in
  OneDrive or iCloud. With other backup apps it says "I could not see a backup", not "you have none".
- **On a Mac, folders are private until you allow them.** macOS asks before an app may look in Desktop,
  Documents and Downloads, and keeps the Trash and phone backups behind Full Disk Access. The disk
  report says which folders it was not allowed to count and how to allow them.
- **Apps set to "Open at Login" on a Mac are not listed.** macOS only shows that list to you. Background
  helpers that apps install are listed.
- **Some readings need admin rights and are skipped:** drive health on Linux, temperature on Windows, and
  battery wear on Windows laptops that do not report their design capacity.
- **BitLocker can be unclear.** Windows does not always say, without admin rights, whether the drive is
  encrypted. The report then says it could not tell, and where to look.
- **Windows services and scheduled tasks** are not part of the startup list.

## Development

```bash
npm install
npm test
```

The readers for each system's output are tested against recorded output in
[`test/fixtures`](test/fixtures); that folder's README says where each file came from. The verdict rules
are tested with made-up facts, one healthy computer and then one thing wrong at a time. CI also runs every
check for real on Linux, macOS and Windows.

## License

MIT. Made by [Larkwright](https://github.com/getlarkwright).
