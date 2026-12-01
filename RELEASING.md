# Releasing

Publishing runs from GitHub Actions (`.github/workflows/publish.yml`): tests, then npm through
trusted publishing (no npm token stored anywhere), then the entry in the official MCP Registry, and the
Claude Desktop extension (`computer-vitals-<version>.mcpb`, built by `scripts/build-mcpb.sh`) attached to the release.

## Each release

1. Refresh the dated facts in `src/data/os-support.json` from the pages listed in its `sources`, and set
   `asOf` to today's date:
   - Windows: the end date of each Windows 11 version (Home and Pro), and the Windows 10 dates.
   - macOS: the versions that got the newest security updates on Apple's security releases page, and the
     newest version number of each.
   Check every date against the page itself, not from memory. `npm test` fails if the file is malformed.
2. Bump `version` in `package.json`, `manifest.json`, both places in `server.json`, and the README install lines
   (including the `.mcpb` file name), run `npm install --package-lock-only`, then commit and push to `main`.
3. Wait for CI to pass on Linux, macOS and Windows.
4. Publish a GitHub release whose tag is `v` plus that version, for example `v0.1.1`. Prereleases are skipped.
5. Check it: `npm view computer-vitals version`, then `npx -y computer-vitals@<version> --version` from an
   empty folder, and the server's entry in the MCP Registry.

## First version and the one-time npm setup

npm adds a trusted publisher in the package's own settings, so the package has to exist first. Version 0.1.0
is therefore published by hand (`npm publish`, with the maintainer's passkey). The registry and extension
steps can then be run by publishing the GitHub release.

Then, on npmjs.com, open the package's **Settings → Trusted Publisher**, choose **GitHub Actions**, and enter:

| Field | Value |
| --- | --- |
| Organization or user | `getlarkwright` |
| Repository | `computer-vitals` |
| Workflow filename | `publish.yml` |
| Environment | (leave empty) |

Allow direct `npm publish`. The fields are case-sensitive, and npm does not check them when you save;
a mistake shows up only as an `ENEEDAUTH` error at publish time. npm expires a new trusted publisher that
has not published within 2 days, so add it shortly before a release.

Once one release has gone out this way, set **Publishing access** to "Require two-factor authentication and
disallow tokens". Trusted publishing keeps working with that setting.
