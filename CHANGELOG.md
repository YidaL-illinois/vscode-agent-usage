# Changelog

Changes are grouped by version following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.1] - 2026-12-04

### Added

- A status bar screenshot, contribution and security guides, and issue templates.
- CI builds for macOS, Linux and Windows, and a tag-triggered GitHub Release with a VSIX and SHA-256 checksum.

### Changed

- The packaged README links to the screenshot, translation and license files on GitHub.

## 0.3.0 - 2026-12-03

### Added

- Agent Battery shows the remaining quota with 101 battery levels, an optional agent logo and reset countdown. Click the battery to inspect quota windows.
- Agent selection, English and Simplified Chinese UI, and automatic migration from My Codex Monitor.

### Changed

- Codex runs as a selectable provider. Account changes clear the previous account's data, and output redaction covers the status bar, logs, menus and clipboard.

## 0.2.0

### Added

- Optional reset countdowns for the first quota window or all windows, updated every minute without another usage request.

## 0.1.0

### Added

- My Codex Monitor displays Codex usage windows and reset times in the VS Code status bar.
- Read-only file credentials, scheduled and manual refresh, retry backoff, and redacted diagnostics.

[0.3.1]: https://github.com/YidaL-illinois/vscode-agent-battery/releases/tag/v0.3.1
