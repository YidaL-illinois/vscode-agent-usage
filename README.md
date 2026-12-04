# Agent Battery

[![CI](https://img.shields.io/github/actions/workflow/status/YidaL-illinois/vscode-agent-battery/ci.yml?branch=main&label=CI)](https://github.com/YidaL-illinois/vscode-agent-battery/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/YidaL-illinois/vscode-agent-battery/blob/main/LICENSE) [![Version](https://img.shields.io/badge/version-0.3.1-blue)](https://github.com/YidaL-illinois/vscode-agent-battery/releases/tag/v0.3.1)

[简体中文](README.zh-CN.md)

Agent Battery shows the remaining quota for AI coding agents in the VS Code status bar.

![Agent Battery status bar](docs/images/statusbar.png)

## Supported agents

Version 0.3 supports Codex signed in with a ChatGPT account and file-based credentials. Claude Code, Grok, and WorkBuddy are planned. Hover over the battery to see each quota window and its reset time. Click it to open agent details.

## Install

Use VS Code 1.85 or later. Install the VSIX from a terminal or choose **Extensions: Install from VSIX…** in the Command Palette.

```sh
code --install-extension agent-battery-0.3.1.vsix
```

To build the VSIX locally, use Node.js 22 or later and run `npm ci` followed by `npm run package`.

## Settings

All settings apply to the VS Code window.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `agentBattery.agents` | `array` | `["auto"]` | `auto` shows detected signed-in agents. List `codex` explicitly to always show it, or use `[]` to show none. If the list contains `auto`, automatic selection takes precedence. |
| `agentBattery.display` | `string` | `battery` | `battery` shows the agent label and battery. `batteryCountdown` adds a reset countdown. `text` shows the remaining percentage and any reset countdown. |
| `agentBattery.drivingWindow` | `string` | `tightest` | With two windows, `tightest` uses the one with the highest used percentage, `short` uses the shorter window, and `long` uses the longer one. A single window is always used. |
| `agentBattery.refreshIntervalMinutes` | `number` | `5` | Automatic refresh interval in minutes, from 1 to 60. |
| `agentBattery.warningThreshold` | `number` | `80` | Used percentage that triggers the warning color, from 1 to 100. |
| `agentBattery.criticalThreshold` | `number` | `95` | Used percentage that triggers the critical color, from 1 to 100. The extension swaps the thresholds if the critical threshold is lower. |
| `agentBattery.pauseWhenUnfocused` | `boolean` | `true` | Pause automatic refresh and countdown redraws while VS Code is unfocused. |
| `agentBattery.language` | `string` | `auto` | `auto` follows the VS Code display language. Choose `en` or `zh-cn` to set it explicitly. |
| `agentBattery.agentLabel` | `string` | `icon` | `icon` shows the agent logo when available. `letter` always shows the agent's letter. |
| `agentBattery.codex.home` | `string` | `""` | Codex credentials directory. When empty, uses `CODEX_HOME` and then `~/.codex`. |

The battery displays the remaining percentage. The label and battery use amber at the warning threshold and coral red at the critical threshold or when the quota is exhausted. The countdown and status bar background keep their theme colors.

## Privacy and security

Agent Battery reads the selected agents' credentials in read-only mode. It leaves token refresh to Codex and reads credentials again on every usage refresh. Automatic detection checks for a credential file by metadata. Only selected agents have credential contents read and usage requests sent. Logs and copied debug info are redacted. The extension has zero third-party runtime dependencies.

## Migrating from My Codex Monitor

Agent Battery automatically migrates applicable user and workspace settings from My Codex Monitor. Values that are already set in Agent Battery take precedence. Uninstall My Codex Monitor to avoid duplicate status bar entries.

## License and trademarks

Agent Battery is licensed under the [MIT License](LICENSE). Agent logos are trademarks of their respective owners and identify the corresponding agents. Agent Battery is unaffiliated with those companies. [Third-Party Notices](THIRD_PARTY_NOTICES.md)
