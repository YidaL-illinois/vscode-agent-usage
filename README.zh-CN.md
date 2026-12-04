# Agent Battery

[![CI](https://img.shields.io/github/actions/workflow/status/YidaL-illinois/vscode-agent-battery/ci.yml?branch=main&label=CI)](https://github.com/YidaL-illinois/vscode-agent-battery/actions/workflows/ci.yml) [![MIT 许可](https://img.shields.io/badge/license-MIT-blue)](https://github.com/YidaL-illinois/vscode-agent-battery/blob/main/LICENSE) [![版本](https://img.shields.io/badge/version-0.3.1-blue)](https://github.com/YidaL-illinois/vscode-agent-battery/releases/tag/v0.3.1)

[English](https://github.com/YidaL-illinois/vscode-agent-battery/blob/main/README.md)

Agent Battery 在 VS Code 状态栏显示 AI 编程 Agent 的剩余额度。

![Agent Battery 状态栏](docs/images/statusbar.png)

## 支持的 Agent

0.3 版支持使用 ChatGPT 账号登录且将凭证保存在文件中的 Codex。后续计划支持 Claude Code、Grok 和 WorkBuddy。悬停在电池上可查看各额度窗口及重置时间，点击可打开 Agent 详情。

## 安装

使用 VS Code 1.85 或更高版本。可在终端安装 VSIX，也可在命令面板中选择 **扩展：从 VSIX 安装…**。

```sh
code --install-extension agent-battery-0.3.1.vsix
```

本地构建 VSIX 需要 Node.js 22 或更高版本。依次运行 `npm ci` 和 `npm run package`。

## 设置

所有设置都作用于当前 VS Code 窗口。

| 键名 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `agentBattery.agents` | `array` | `["auto"]` | `auto` 显示检测到已登录的 Agent。可明确列出 `codex` 以始终显示，或使用 `[]` 隐藏全部。列表包含 `auto` 时，优先使用自动选择。 |
| `agentBattery.display` | `string` | `battery` | `battery` 显示 Agent 标签和电池，`batteryCountdown` 还显示重置倒计时，`text` 显示剩余百分比和可用的重置倒计时。 |
| `agentBattery.drivingWindow` | `string` | `tightest` | 有两个窗口时，`tightest` 使用已用比例最高的窗口，`short` 使用周期较短的窗口，`long` 使用周期较长的窗口。只有一个窗口时直接使用它。 |
| `agentBattery.refreshIntervalMinutes` | `number` | `5` | 自动刷新间隔，范围 1–60 分钟。 |
| `agentBattery.warningThreshold` | `number` | `80` | 触发警告颜色的已用百分比，范围 1–100。 |
| `agentBattery.criticalThreshold` | `number` | `95` | 触发危急颜色的已用百分比，范围 1–100。危急阈值低于警告阈值时，扩展会交换两者。 |
| `agentBattery.pauseWhenUnfocused` | `boolean` | `true` | VS Code 失焦时暂停自动刷新和倒计时重绘。 |
| `agentBattery.language` | `string` | `auto` | `auto` 跟随 VS Code 显示语言，也可明确选择 `en` 或 `zh-cn`。 |
| `agentBattery.agentLabel` | `string` | `icon` | `icon` 优先显示 Agent 标志，无标志时显示字母。 `letter` 始终显示字母。 |
| `agentBattery.codex.home` | `string` | `""` | Codex 凭证目录。留空时优先使用 `CODEX_HOME`，否则使用 `~/.codex`。 |

电池显示剩余百分比。达到警告阈值时，标签和电池变为琥珀色。达到危急阈值或额度用尽时，两者变为珊瑚红。倒计时和状态栏背景沿用主题颜色。

## 隐私与安全

Agent Battery 以只读方式访问所选 Agent 的凭证。Token 由 Codex 刷新，扩展每次刷新用量时重新读取凭证。自动检测仅检查凭证文件的元数据。只有生效的 Agent 才会被读取凭证内容并发起用量请求。日志和复制的调试信息均经过脱敏。扩展没有第三方运行时依赖。

## 从 My Codex Monitor 迁移

Agent Battery 会自动迁移 My Codex Monitor 适用的用户和工作区设置。Agent Battery 中已经设置的值优先。卸载 My Codex Monitor 可避免出现重复的状态栏项。

## 许可与商标

Agent Battery 采用 [MIT 许可](https://github.com/YidaL-illinois/vscode-agent-battery/blob/main/LICENSE)。各 Agent 的标志是其所有者的商标，仅用于标明对应 Agent。Agent Battery 与这些公司没有关联。[第三方声明](THIRD_PARTY_NOTICES.md)
