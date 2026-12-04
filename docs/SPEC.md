# Agent Battery — 实现规格 v2.10（对应扩展版本 0.3.0）

本文件是给实现者（Codex）的唯一规格来源。v2.0 取代 v1.3：项目由 My Codex Monitor 改名为 Agent Battery，改成「多 Agent provider 架构 + 电池图标」。v1.3 原文归档在 `docs/archive/SPEC-v1.3.md`，只作历史参考，**与本文冲突时一律以本文为准**。

所有显示文字以第 9 节的文案表为准，必须逐字一致。

---

## 1. 目标与非目标（v0.3）

做：
- 改名为 Agent Battery（扩展 ID `deric-local.agent-battery`），自动迁移旧设置。
- provider 架构：每个 Agent 是一个 provider，本版只实现 **Codex** 一个 provider，但选择、渲染、调度、调试信息都按多 provider 写。
- 用户选择显示哪些 Agent：没选的 Agent 完全不显示、不请求、不读凭证。
- 电池外观：每个 Agent 由两个相邻的状态栏项组成：「字母 + 电池图标（剩余百分比画在电池内部）」和「可选的重置倒计时」。
- 用前景色表示警告和危急（柔和琥珀 / 柔和珊瑚红）：**字母和电池一起变色**，倒计时保持主题默认颜色；**任何状态都不设置 backgroundColor**，即不出现色块。
- 中英双语，按设置或 VS Code 显示语言切换。

不做（留给后续版本）：Claude Code provider（v0.4）、Grok / WorkBuddy provider（v0.5）、消耗速度和阈值提醒、上架商店。

---

## 2. 文件结构

```text
agent-battery/                       （本地文件夹仍叫 Codex usage monitor，不改名）
├── AGENTS.md
├── docs/SPEC.md                     本文件
├── docs/archive/SPEC-v1.3.md
├── package.json / package.nls.json / package.nls.zh-cn.json
├── tsconfig.json / .vscodeignore / LICENSE / README.md
├── images/battery-icons.woff        生成物，101 个字形
├── images/battery-icons/*.svg       生成物，不打进 .vsix
├── scripts/generate-battery-icons.mjs
├── src/
│   ├── extension.ts                 activate：迁移设置 → 创建 AgentBattery → start()
│   ├── core/
│   │   ├── types.ts                 Provider、UsageSnapshot、UsageWindow、ErrorKind
│   │   ├── registry.ts              所有 provider 的列表（本版只有 codex）
│   │   ├── selection.ts             纯函数：根据设置和检测结果算出要显示的 provider
│   │   ├── battery.ts               纯函数：剩余百分比 → 图标 ID、驱动窗口选择、倒计时格式
│   │   ├── format.ts                纯函数：状态栏文字、颜色键、悬停 Markdown（通过 t() 取文案）
│   │   ├── i18n.ts                  纯函数：文案表（en、zh-cn）与 t(key, args)
│   │   ├── scheduler.ts             纯函数：退避、到期判断（沿用 v1.3）
│   │   └── redact.ts                纯函数：脱敏（沿用 v1.3）
│   ├── providers/codex/
│   │   ├── index.ts                 codexProvider：实现 Provider 接口
│   │   ├── codexHome.ts / auth.ts / usageClient.ts / parse.ts   沿用 v1.3（见附录 B）
│   ├── ui/
│   │   ├── agentBattery.ts          总控制器：设置、选择、为每个选中的 provider 建一个 ProviderMonitor
│   │   ├── providerMonitor.ts       单个 provider 的刷新、调度、监听、调试记录（即 v1.3 的 Monitor）
│   │   ├── statusItem.ts            单个状态栏项的薄壳
│   │   └── quickPicks.ts            选择 Agent、查看详情两个弹出列表
│   └── migration.ts                 旧设置迁移
└── test/
```

纯函数模块（`core/` 全部、`providers/codex/` 中除网络和文件读取外的部分）不得 import `vscode`。

---

## 3. package.json 要点

```jsonc
{
  "name": "agent-battery",
  "displayName": "Agent Battery",
  "description": "%description%",
  "version": "0.3.0",
  "publisher": "deric-local",
  "license": "MIT",
  "private": true,
  "engines": { "vscode": "^1.85.0" },
  "main": "./out/src/extension.js",
  "activationEvents": ["onStartupFinished"],
  "extensionKind": ["ui"],
  "scripts": {
    "icons": "node scripts/generate-battery-icons.mjs",
    "compile": "tsc -p .",
    "test": "npm run compile && node --test \"out/test/**/*.test.js\"",
    "package": "npm run icons -- --check && npm test && vsce package --allow-missing-repository"
  }
}
```

- 所有面向用户的清单文字（命令标题、设置说明、description）用 `%key%` 占位，英文写在 `package.nls.json`，中文写在 `package.nls.zh-cn.json`。
- devDependencies 只允许：`typescript`、`@types/node`、`@types/vscode`、`@vscode/vsce`，以及生成图标用的 `polygon-clipping`、`svgicons2svgfont`、`svg2ttf`、`ttf2woff`。`dependencies` 必须为空。

### 3.1 命令（category 为 `Agent Battery`）

| command | 英文标题 | 中文标题 | 行为 |
| --- | --- | --- | --- |
| `agentBattery.refresh` | Refresh | 立即刷新 | 刷新所有选中的 Agent |
| `agentBattery.selectAgents` | Choose Agents… | 选择要显示的 Agent… | 第 6 节 |
| `agentBattery.showDetails` | Show Details | 查看详情 | 第 7.5 节；状态栏项的点击命令 |
| `agentBattery.showLog` | Show Log | 显示日志 | 显示 `Agent Battery` 日志通道 |
| `agentBattery.copyDebugInfo` | Copy Debug Info | 复制调试信息 | 第 10 节 |
| `agentBattery.openSettings` | Open Settings | 打开设置 | `workbench.action.openSettings`，参数 `@ext:deric-local.agent-battery` |

spike 分支里的两个预览命令不进入正式版。

### 3.2 设置项（title `Agent Battery`）

| key | type | default | 说明 |
| --- | --- | --- | --- |
| `agentBattery.agents` | array，元素 enum `auto` / `codex` | `["auto"]` | 要显示的 Agent。`["auto"]`：显示本机检测到已登录的全部 Agent；明确列出的 id：只显示这些；`[]`：一个都不显示。列表里同时有 `auto` 和具体 id 时按 `["auto"]` 处理 |
| `agentBattery.display` | enum `battery` / `batteryCountdown` / `text` | `battery` | `battery`：字母 + 电池；`batteryCountdown`：再加重置倒计时；`text`：不用电池图标，显示文字百分比 |
| `agentBattery.drivingWindow` | enum `tightest` / `short` / `long` | `tightest` | 有两个窗口时，电池显示哪个：`tightest` 已用比例更高的那个；`short` 窗口秒数小的；`long` 窗口秒数大的。只有一个窗口时就用它 |
| `agentBattery.refreshIntervalMinutes` | number | 5 | 1–60 |
| `agentBattery.warningThreshold` | number | 80 | 已用百分比，1–100 |
| `agentBattery.criticalThreshold` | number | 95 | 已用百分比，1–100；小于 warning 时两者交换并 `log.warn` |
| `agentBattery.pauseWhenUnfocused` | boolean | true | 同 v1.3 |
| `agentBattery.language` | enum `auto` / `en` / `zh-cn` | `auto` | 状态栏、悬停、弹出列表的语言。`auto`：`vscode.env.language` 以 `zh` 开头用中文，否则英文 |
| `agentBattery.agentLabel` | enum `icon` / `letter` | `icon` | 主项前面显示什么：`icon` 显示 Agent 的 logo 图标（该 Agent 没有图标时退回字母）；`letter` 显示字母 |
| `agentBattery.codex.home` | string | `""` | Codex 凭证目录，规则同 v1.3 的 `codexMonitor.codexHome` |

所有 `agentBattery.*` 设置在 package.json 中声明 `"scope": "window"`（只能在用户或工作区层设置，没有文件夹层）；运行时用不带 URI 的 `getConfiguration('agentBattery')` 读取。状态栏属于整个窗口，不跟随某个文件夹。

数值设置在代码里再夹取一次，非法值用默认值。设置变化立即生效。

### 3.3 图标与颜色

- `contributes.icons`：`ab-battery-0` … `ab-battery-100` 共 101 个，`fontPath` 为 `./images/battery-icons.woff`，码位 `U+E000 + n`（n 为百分比）。这一段由 `scripts/generate-battery-icons.mjs` 写入 package.json，`--check` 模式只校验不写入，不一致时以非零退出。
- `contributes.icons` 另含 Agent 图标（v2.9）：`ab-agent-codex` → `U+E100`、`ab-agent-claude` → `U+E101`、`ab-agent-grok` → `U+E102`，与电池字形在同一个 woff 里，同样由生成脚本写入 package.json。WorkBuddy 暂无图标，使用字母。
- `contributes.colors`：

| id | dark | light | highContrast | highContrastLight |
| --- | --- | --- | --- | --- |
| `agentBattery.warningForeground` | `#D9B44A` | `#9A6B00` | `#FFD866` | `#7A5200` |
| `agentBattery.criticalForeground` | `#E8776D` | `#C2483D` | `#F48771` | `#A1260D` |

---

## 4. 电池图标生成（scripts/generate-battery-icons.mjs）

在 spike 分支的生成脚本基础上扩展：
- 生成 0–100 共 101 个 SVG：扁长电池，宽高比约 2:1，外框圆角矩形 + 右侧凸起，内部填充宽度 = 百分比。
- 百分比数字画在电池内部，水平垂直居中：数字落在填充区的部分镂空，落在空白区的部分实心（单色字形）。`100` 只画满格，不画数字。`0` 画空电池加数字 `0`。
- 输出 `images/battery-icons.woff` 和 `images/battery-icons/ab-battery-<n>.svg`；同样输入必须生成字节一致的输出（不写入时间戳）。
- 同时更新 package.json 的 `contributes.icons`；`--check` 模式见 3.3。
- `.vscodeignore` 排除 `scripts/**`、`images/battery-icons/**` 和 `assets/**`，保留 `images/battery-icons.woff`。
- **Agent 图标（v2.9）**：读取 `assets/agent-icons/<id>.svg`（codex、claude、grok），每个文件只有一条单色 path。按 viewBox 等比缩放到电池字形的高度（与电池外框同高、垂直居中），宽度按原比例，左右各留 1/16 em 边距。`fill-rule="evenodd"` 的图形（grok）必须转换成字体的非零环绕规则下等价的轮廓，镂空处保持镂空；曲线可以先展平为折线（容差不大于 0.02 em）再用 polygon-clipping 处理。同样输入生成字节一致的输出。
- `assets/agent-icons/SOURCES.md` 记录每个文件的来源包、版本、许可、SHA-256 和获取日期；仓库根目录新增 `THIRD_PARTY_NOTICES.md`，列出 Bootstrap Icons（MIT，附完整许可文本）、@lobehub/icons-static-svg（MIT；npm 包内没有 LICENSE 文件，写明依据是 package.json 的 license 字段并附 MIT 许可文本）、Simple Icons（CC0-1.0），并声明：各 logo 是其所有者的商标，Agent Battery 与这些公司没有关联，仅用于标明对应 Agent。`THIRD_PARTY_NOTICES.md` 要打进 vsix。

---

## 5. provider 架构（core/types.ts）

```ts
type ProviderId = 'codex';                       // 后续版本扩展
type ErrorKind = 'not_logged_in' | 'credential_unavailable' | 'unsupported_auth'
               | 'auth_expired' | 'network' | 'api_error';

interface UsageWindow { id: string; usedPercent: number; windowSeconds?: number; resetAt?: number; label: string }
interface UsageSnapshot { plan?: string; windows: UsageWindow[]; limitReached: boolean; fetchedAt: number; fieldNames: string[] }

type ProviderResult =
  | { kind: 'ok'; snapshot: UsageSnapshot; accountKey?: string; http?: { status: number; ms: number } }
  | { kind: 'error'; error: ErrorKind; transient: boolean; detail?: string; accountKey?: string; http?: { status?: number; ms: number } };

interface ProviderContext { settings: ResolvedSettings; userAgent: string; now: () => number; registerSecret(value: string): void; reportAccount(accountKey: string): void }

interface Provider {
  id: ProviderId;
  shortLabel: string;            // 状态栏字母，Codex 为 "C"
  iconId?: string;               // Agent 图标 id，Codex 为 "ab-agent-codex"；没有图标时省略
  displayName: string;           // "Codex"
  detect(ctx: ProviderContext): Promise<boolean>;          // 只做存在性检查，见下方 detect 规则
  fetch(ctx: ProviderContext, signal: AbortSignal): Promise<ProviderResult>;   // 永不 reject
  watchTargets(ctx: ProviderContext): { dir: string; file: string }[];         // 需要监听的凭证文件
  errorHintKey(error: ErrorKind): string;                  // 第 9 节文案表里的 key，给出该 provider 专属的处理建议
}
```

- **detect 规则**：只允许用 `fs.promises.stat` / `access` 检查凭证文件是否存在且为普通文件，**不得 open、不得读取任何文件内容**（包括 auth.json 和 config.toml），不发网络请求。Codex：`<codexHome>/auth.json` 存在且为普通文件 → true；codexHome 的解析只用设置和环境变量，不读文件。detect 与 fetch 不得共用 `readCredentials()`；凭证内容只在生效 provider 的 `fetch()` 中读取。
- **取消一路传到底**：`fetch()` 收到的 `signal` 必须传进凭证读取层（Codex 为 `readCredentials(codexHome, signal)`）。异步 open 返回后、回退读取 config.toml 之前、每次读取正文之前都检查 `signal.aborted`，已取消就立即结束、不再读取，并在 `finally` 中关闭已打开的文件句柄。取消后的 fetch 返回的结果被 Monitor 丢弃。
- **敏感值立即登记**：provider 一读到凭证，就在发出网络请求之前，对每个敏感值（accountId 以及凭证中其他会被用作请求头的标识）调用 `ctx.registerSecret(value)`。Monitor 同步把它加入本 provider 的精确替换集合，之后的所有日志和调试输出（包括请求尚未返回时复制的调试信息）都要替换这些值。换号时替换集合保留旧值（只增不减），dispose 时清空。替换集合直接保存原值（内存中的 `Set<string>`，不做指纹）：凭证本来就在本机文件里，内存保存原值不扩大暴露面，规则只要求原值不出现在任何输出中。`accountKey` 同样允许以原值留在内存。
- **账号身份（v2.7）**：Codex 的 `accountKey` 依次取 `tokens.account_id` → id_token 中的 `chatgpt_account_id`；两者都没有时取 `token:` + access_token 原值（只在内存，token 轮换时会被当作换号，代价只是短暂显示加载中）。因此只要读到了凭证，`accountKey` 就一定存在。
- **换号立即生效**：provider 读到凭证后、发出请求之前，与 `registerSecret` 同一时机调用 `ctx.reportAccount(accountKey)`。Monitor 同步比较：与当前快照的 accountKey 不同，就立即丢弃旧快照和旧字段，状态栏显示加载中，已打开的详情列表同步更新；不得等到请求返回。
- **旧数据复用条件（取代此前的「两个都存在且不同才丢弃」）**：只有本次结果的 accountKey 与旧快照的 accountKey 都存在且**相等**时，瞬时失败才可以复用旧快照（stale）；其他任何情况都不复用。
- `label` 由 provider 按窗口秒数生成（规则同 v1.3 §6：`5h`、`7d`、`90m`）。
- `accountKey` 只保存在内存，用于「旧数据只在同一账号内复用」，绝不输出。成功和失败结果都可以带 `accountKey`：只要已经读到凭证，provider 就应填写。Monitor 每次拿到结果时，若新旧 accountKey 都存在且不同，先丢弃旧快照，再按附录 C 判断是否进入 stale。
- `core/registry.ts` 导出 `PROVIDERS: readonly Provider[]`，顺序即状态栏从左到右的顺序。本版为 `[codexProvider]`。
- Codex provider 的凭证、接口、解析完全沿用 v1.3（附录 B），错误映射：`not_logged_in` / `corrupt` → `not_logged_in`；`keyring` → `credential_unavailable`；`api_key` → `unsupported_auth`；HTTP 401/403 → `auth_expired`；`network` → `network`（transient）；`transient_http` → `api_error`（transient）；`http` / `schema` / 解析失败 → `api_error`。

---

## 6. 选择显示哪些 Agent

### 6.1 生效集合（core/selection.ts，纯函数）

`resolveActive(agentsSetting, registryIds, detected: Set<ProviderId>): ProviderId[]`
- 设置含 `auto` → registry 中所有 `detected` 为真的 id；
- 否则 → 设置里列出的、且存在于 registry 的 id（未知 id 忽略并 `log.warn` 一次）；
- `[]` → 空列表；
- 结果按 registry 顺序排序、去重。

明确选中但未检测到登录的 Agent **照样显示**（显示「未登录」状态），这样用户知道它为什么没数据；`auto` 模式下未登录的 Agent 不显示。

检测时机：启动时、`agents` 设置变化时、每次全局刷新前、窗口回到前台时、打开 6.2 的弹出列表时；`auto` 模式下另加：生效 provider 的凭证文件收到 delete 事件，防抖结束后先重新 detect，结果为 false 就立即把它移出生效集合（不再读取凭证，也不发请求）。每次检测带一个递增的代次号，检测返回时代次已过期就丢弃结果。凭证文件的任何事件（change / create / delete）都会让在途的删除后重新检测过期；过期的检测结果不得移除 provider，而是在防抖结束后按最新状态重新检测一次。生效集合变化时，新增的 provider 立即建状态栏项并刷新，移除的 provider 立即 dispose（取消在途请求、清除计时器和监听、移除状态栏项）。**未生效的 provider 不读凭证内容、不发请求、不建监听。** 对未生效 provider 唯一允许的操作是 detect() 的存在性检查，而且只发生在 `auto` 模式或打开 6.2 的弹出列表时；显式列表模式下的启动、刷新、聚焦都不得对未选中的 provider 调用 detect()。

### 6.2 「选择要显示的 Agent…」弹出列表（ui/quickPicks.ts）

- `vscode.window.createQuickPick`，`canSelectMany: true`。
- 第一项：`$(sparkle) 自动：显示所有已登录的 Agent`（英文 `Automatic: show every signed-in agent`）。
- 之后每个 registry provider 一项：label 为 displayName，description 为「已登录」或「未检测到登录」。
- 预先勾选：设置为 `auto` 时只勾第一项；否则勾选对应 provider。
- 确认时：勾了「自动」→ 写入 `["auto"]`；否则写入勾选的 id 列表（可以为空）。写入 `ConfigurationTarget.Global`。
- 勾了「自动」同时又勾了具体 Agent：按「自动」处理，并在写入前不弹任何额外提示。

### 6.3 一个都不显示时

生效集合为空时，只显示一个占位状态栏项：`$(plug) Agent Battery`，悬停文字为文案 `noAgents`，点击打开 6.2 的弹出列表。用户可以右键状态栏隐藏它。

---

## 7. 状态栏渲染

### 7.1 每个 provider 两个相邻的状态栏项

VS Code 的 `StatusBarItem.color` 会给整个状态栏项着色。效果图要求字母和电池一起变色、倒计时不变色，所以每个 provider 拆成两个相邻的状态栏项，从左到右：

| 项 | id | priority | 内容 | 颜色 |
| --- | --- | --- | --- | --- |
| 主项 | `agentBattery.<id>` | `10000 - index * 2` | 字母 + 电池图标，如 `C $(ab-battery-98)`；错误时 `C $(warning)`；加载时 `C $(sync~spin)`；`text` 模式下为 `C 98%` | 按 7.3（字母和电池一起变色） |
| 倒计时项 | `agentBattery.<id>.countdown` | `10000 - index * 2 - 1` | 倒计时、恢复倒计时、`$(history)` | 永远 `undefined` |

- index 为该 provider 在 registry 中的序号，保证电池组相邻、顺序固定。
- 倒计时项没有内容时调用 `hide()`，有内容时 `show()`；主项始终显示。
- 两项的 `name` 分别为 `Agent Battery: <displayName>`、`Agent Battery: <displayName> countdown`；两项共用同一个悬停内容。
- 两项的 `command` 都是 `agentBattery.showDetails`。
- **永远不设置 `backgroundColor`**。颜色只通过 `color` 设置为 `new ThemeColor('agentBattery.warningForeground' | 'agentBattery.criticalForeground')` 或 `undefined`。

### 7.2 状态栏文字（format.ts）

下表是两个状态栏项从左到右拼起来的样子：主项（字母 + 电池）、倒计时项（最后一段空格只是示意，实际是两个独立的项）。format.ts 分别输出两项的文字。

记驱动窗口为 W（按 `drivingWindow` 设置从 `windows` 中选；只有一个窗口时就是它）。剩余百分比 `r = 100 - Math.round(W.usedPercent)`，夹到 0–100。

| 状态 | `battery` | `batteryCountdown` | `text` |
| --- | --- | --- | --- |
| 加载中 | `C $(sync~spin)` | 同左 | 同左 |
| 正常 | `C $(ab-battery-<r>)` | `C $(ab-battery-<r>) <倒计时>` | `C <r>%` + 倒计时时 ` · <倒计时>` |
| 旧数据（stale） | 正常文字后加 ` $(history)` | 同左 | 同左 |
| 已触顶 | `C $(ab-battery-0) <恢复倒计时>`（无论 display 设置都显示恢复倒计时） | 同左 | `C 0% · <恢复倒计时>` |
| 错误 | `C <错误图标>` | 同左 | 同左 |

- 「C」为 provider 的**标签**（v2.9）：`agentLabel` 为 `icon` 且 provider 有 `iconId` 时为 `$(<iconId>)`，否则为 `shortLabel`。例：`$(ab-agent-codex) $(ab-battery-98)`；`text` 模式为 `$(ab-agent-codex) 98%`。标签和电池在同一个主项里，一起变色。
- 主项设置 `accessibilityInformation`（经 `finalizeOutput`，kind 为 `plain`）：正常时 `Codex：剩余 98%` / `Codex: 98% left`；错误时 `Codex：<错误标签>` / `Codex: <error label>`；加载时 `Codex：正在刷新` / `Codex: refreshing`。
- 电池图标**精确**选取 `ab-battery-<r>`（101 档，不再取近似档位），其中 r 就是本节开头定义的 `100 - Math.round(W.usedPercent)`（夹到 0–100）。**唯一口径是对已用百分比四舍五入**，这样状态栏、悬停表格里的「已用 + 剩余 = 100」始终成立；不得对剩余百分比单独四舍五入。例：已用 0.5 → r = 99；已用 99.5 → r = 0；已用 0.4 → r = 100；已用 99.4 → r = 1。
- `<倒计时>` 为 W 的重置倒计时，格式沿用 v1.3 §7.2：`6d20h`、`6d`、`2h13m`、`2h`、`45m`、`<1m`，向下取整；W 没有 resetAt 或已过去时不显示（连同前面的空格）。`text` 模式下没有倒计时时去掉 ` · <倒计时>`。
- 已触顶时的恢复倒计时取用满（usedPercent ≥ 100）的窗口里最晚的 resetAt；没有用满的窗口时取所有窗口里最晚的。
- 错误图标：`not_logged_in` → `$(account)`，`credential_unavailable` → `$(key)`，`unsupported_auth` → `$(circle-slash)`，`auth_expired` → `$(warning)`，`network` → `$(cloud-offline)`，`api_error` → `$(question)`。
- 手动刷新进行中：把电池图标或错误图标替换为 `$(sync~spin)`，其余不变。

### 7.3 颜色（只作用于主项：字母和电池一起变色）

- 已触顶 → critical；
- 否则按 W 的已用百分比：≥ criticalThreshold → critical；≥ warningThreshold → warning；否则无颜色；
- 错误：`auth_expired`、`api_error` → warning；其余无颜色；加载中无颜色。

### 7.4 悬停 Markdown

一个 provider 的悬停内容（以中文为例；英文见第 9 节）：

```
**Codex** · Plus

| 窗口 | 剩余 | 已用 | 重置时间 |
| :-- | --: | --: | :-- |
| 7 天 | 98% | 2% | 12月9日 17:39（6 天 20 小时后） |

**已触顶**：额度恢复前，Codex 的请求会被拒绝。          ← 仅触顶时

最近一次刷新失败（网络错误：ETIMEDOUT），以上数据来自 12:00。   ← 仅 stale 时

更新于 12:00:00 · 点击查看全部 Agent
```

- 表格按窗口秒数从小到大列出全部窗口；剩余 = 100 − 四舍五入后的已用。
- 套餐名、时间格式、Markdown 转义规则沿用 v1.3 §7.4（中文）；英文格式见第 9 节。
- 错误状态的悬停：标题 `**<displayName>：<错误标签>**`，下一段为该 provider 的处理建议（`errorHintKey`），有 detail 时再加 `详情：<转义后的 detail>`，最后一行 `点击查看全部 Agent`。`auth_expired` 连续 ≥ 3 次时追加 v1.3 的「建议重新登录」提示（文案见第 9 节）。这里单独计数「连续 auth_expired 次数」：本次是 `auth_expired` 就 +1，成功或任何其他错误都清零；不能用总的连续失败数代替。

### 7.5 「查看详情」弹出列表

- `createQuickPick`，单选。每个生效 provider 一个分组（`QuickPickItemKind.Separator` 标题为 displayName），组内每个窗口一项：label `7d  剩余 98%`（英文 `7d  98% left`），description 为重置绝对时间 + 相对时间；错误状态时一项显示错误标签和处理建议。
- 列表打开期间保持实时：任何 provider 的结果变化、换号、生效集合变化、语言变化时，就地重建 items（尽量保持当前高亮的那一项）；被移除的 provider 分组立即消失；换号后旧账号的数据不得继续出现在列表里。列表关闭时取消这些订阅。
- 列表底部固定三项操作：`$(refresh) 立即刷新`、`$(checklist) 选择要显示的 Agent…`、`$(gear) 打开设置`，选中时执行对应命令。

---

## 8. 刷新与调度

- 每个生效 provider 一个 `ProviderMonitor`，各自独立计时、退避、去重、监听凭证文件、记录调试信息；规则完全沿用附录 C（v1.3 §8.2–8.5），其中「Codex」改为「该 provider」，凭证监听目标来自 `watchTargets()`。
- 倒计时重渲染计时器：只要有任何 provider 的状态栏文字含倒计时（`batteryCountdown` 模式、`text` 模式，或任何模式下已触顶时的恢复倒计时），就由 `AgentBattery` 统一维护一个 60 秒的重渲染计时器（只重渲染，不请求）；失焦且开启暂停时停止，回到前台立即重渲染一次再恢复；dispose 时清理。
- `agentBattery.refresh` 命令对所有生效 provider 各自调用 `refresh('手动', true)`。
- 失焦且开启暂停时收到凭证文件事件：不发请求，只记「待刷新」；回到前台时，若有待刷新或 `nextDueAt` 已到期，立即刷新一次（两者合并为一次）。
- 请求进行中收到文件事件：记「待补刷」，该请求的 finally 中立即补刷一次（不再等防抖），同时清除尚未触发的防抖计时器。

---

## 9. 文案表（core/i18n.ts）

`t(key, ...args)` 按语言取文案，`{0}`、`{1}` 为参数占位。所有用户可见的运行时文字都必须走 `t()`。至少包含下列 key（实现时可以增加，但下列文字必须逐字一致）：

| key | en | zh-cn |
| --- | --- | --- |
| `windowHeader` | Window | 窗口 |
| `remainingHeader` | Left | 剩余 |
| `usedHeader` | Used | 已用 |
| `resetHeader` | Resets | 重置时间 |
| `unknown` | Unknown | 未知 |
| `limitReached` | **Limit reached**: {0} requests are blocked until the quota resets. | **已触顶**：额度恢复前，{0} 的请求会被拒绝。 |
| `staleNote` | Last refresh failed ({0}: {1}). Data shown is from {2}. | 最近一次刷新失败（{0}：{1}），以上数据来自 {2}。 |
| `updatedFooter` | Updated {0} · Click to see all agents | 更新于 {0} · 点击查看全部 Agent |
| `err.not_logged_in` | Not signed in | 未登录 |
| `err.credential_unavailable` | Credentials unavailable | 凭证不可读 |
| `err.unsupported_auth` | Unsupported sign-in | 不支持的登录方式 |
| `err.auth_expired` | Credentials expired | 凭证过期 |
| `err.network` | Network error | 网络错误 |
| `err.api_error` | Unexpected response | 接口异常 |
| `hint.codex.not_logged_in` | Run `codex login` in a terminal, then click to refresh. | 在终端运行 `codex login`，完成后点击刷新。 |
| `hint.codex.credential_unavailable` | Codex stores its credentials in the system keychain, which Agent Battery can't read. Set `cli_auth_credentials_store = "file"` in Codex's `config.toml`, then run `codex login`. | Codex 把凭证存在了系统钥匙串里，Agent Battery 读不到。在 Codex 的 `config.toml` 里设置 `cli_auth_credentials_store = "file"`，再运行 `codex login`。 |
| `hint.codex.unsupported_auth` | Usage tracking needs Codex signed in with a ChatGPT account (`codex login`). API keys are billed per use and have no quota windows. | 额度监控需要 Codex 用 ChatGPT 账号登录（`codex login`）。API Key 按量计费，没有额度窗口。 |
| `hint.codex.auth_expired` | Use Codex once (extension or CLI) so it refreshes its credentials; Agent Battery recovers automatically. | 用一次 Codex（扩展或 CLI）让它自动刷新凭证，Agent Battery 会随之自动恢复。 |
| `hint.network` | Can't reach the usage service. Check your network or proxy; retrying with backoff. | 无法连接用量服务。检查网络或代理设置；扩展会自动退避重试。 |
| `hint.api_error` | The usage service returned something unexpected; it may have changed. Run **Agent Battery: Copy Debug Info** to investigate. | 用量接口返回了意料之外的结果，可能已经变化。运行 **Agent Battery: 复制调试信息** 排查。 |
| `hint.reloginAfter` | Failed {0} times in a row. Try signing in again. | 已连续失败 {0} 次，建议重新登录。 |
| `noAgents` | No agents selected. Click to choose which agents to show. | 没有选择任何 Agent。点击选择要显示的 Agent。 |
| `autoItem` | Automatic: show every signed-in agent | 自动：显示所有已登录的 Agent |
| `detected` | Signed in | 已登录 |
| `notDetected` | Not signed in | 未检测到登录 |
| `copied` | Agent Battery: debug info copied (no tokens or account IDs). | Agent Battery：调试信息已复制到剪贴板（不含 token 和账号 ID）。 |
| `copyFailed` | Agent Battery: couldn't build debug info. See the log. | Agent Battery：调试信息生成失败，请查看日志。 |
| `oldExtension` | My Codex Monitor is still installed. Uninstall it to avoid duplicate status bar items. | 检测到旧扩展 My Codex Monitor 仍已安装。卸载它，以免状态栏出现重复的项。 |

英文时间格式：同一天 `Today 15:20`，次日 `Tomorrow 08:05`，其他 `Dec 6, 09:00`；相对时间 `in 3h 20m`、`in 3h`、`in 45m`、`in <1m`、`in 2d 4h`、`in 2d`、`resetting now`。中文格式沿用 v1.3 §7.4。窗口长标签：英文 `5 hours`、`7 days`、`90 minutes`（单数 `1 hour`、`1 day`、`1 minute`）；中文沿用 v1.3。

`text` 显示模式下的剩余百分比文字：英文 `C 98%`，中文 `C 98%`（两种语言相同，均不带「剩」字）。

---

## 10. 调试信息与日志

- 日志通道 `vscode.window.createOutputChannel('Agent Battery', { log: true })`；规则沿用附录 C 中 v1.3 §10，每行带 provider id 前缀，如 `[codex] 刷新成功…`。
- 调试信息 JSON：

```json
{
  "extension": "agent-battery 0.3.0",
  "vscode": "1.xx.x",
  "platform": "darwin arm64",
  "language": "zh-cn",
  "settings": { "agents": ["auto"], "display": "batteryCountdown", "drivingWindow": "tightest", "refreshIntervalMinutes": 5, "thresholds": { "warning": 80, "critical": 95 }, "pauseWhenUnfocused": true },
  "active": ["codex"],
  "providers": {
    "codex": { "detected": true, "codexHome": "~/.codex", "lastAttempt": "ISO", "lastReason": "定时", "lastHttpStatus": 200, "lastDurationMs": 132, "lastError": null, "consecutiveFailures": 0, "responseFields": ["..."], "snapshot": { "plan": "plus", "limitReached": false, "fetchedAt": "ISO", "windows": [{ "id": "primary", "usedPercent": 2, "windowSeconds": 604800, "resetAt": "ISO" }] } }
  }
}
```

- 序列化规则沿用 v1.3 §9：先逐个字符串值 `redact()`，再 `JSON.stringify`，复制前 `JSON.parse` 自检；`responseFields` 白名单、套餐名白名单不变。
- 调试信息里的文字（`lastReason`、`lastError.message` 等）使用当前界面语言，与悬停一致（复用 `localizeDetail()`）。
- **路径脱敏**：任何路径（如 `codexHome`）写入日志或调试信息之前，先 `tildify`，再经 `redactPath()` 逐段处理：段内含 `@` 且 `@` 后有 `.` 加字母结尾的（邮箱形状，本地部分允许非 ASCII）、含 UUID（8-4-4-4-12 位十六进制）的、或含 ≥ 24 位连续 `[A-Za-z0-9_-]` 的，整段替换为 `[REDACTED]`；`~`、`.codex` 这类普通段保持原样。另外，provider 在内存中已知的 accountId 精确值，在所有日志和调试输出中都替换为 `[REDACTED]`。
- `redact()` 增加两条规则：UUID（8-4-4-4-12 位十六进制）→ `[REDACTED]`；邮箱的本地部分允许非 ASCII 字符。附录 C 中列出的保持原样的路径示例仍须原样保留。
- **v2.6 邮箱规则（取代上面的邮箱描述）**：本地部分为 1–64 个「非空白、非 `/` `\` `@` `"` `'` `<` `>`」字符（含非 ASCII）；域名为若干个用 `.` 分隔的标签，每个标签由 Unicode 字母、数字和 `-` 组成，最后一个标签至少 2 个 Unicode 字母、不含数字；邮箱后面紧跟的 `:` `,` `;` `.` `)` `]` `"` `'` 等标点不属于邮箱、保持原样。实现必须是线性的：以每个 `@` 为锚点，向左最多看 64 个字符、向右最多看 255 个字符来判断，不得使用会回溯成二次方的正则。`redactPath()` 中，路径段里**任何位置**含有符合这条规则的邮箱，就整段替换。
- **精确替换的算法**：在原文上找出所有已登记值的全部出现位置（包括互相重叠、自重叠，如登记 `ababa` 时处理 `abababa`），把相交或相邻的区间合并，再把每个合并后的区间整体替换为一个 `[REDACTED]`。用 `indexOf` 逐值逐位置查找即可。
- **输出流水线的顺序（v2.7，取代下一条中「在脱敏前先截断」的说法）**：provider、凭证读取层和任何中间层都**不得截断**错误详情或路径，原样交给 Monitor。截断只能在输出层、并且只能在同一字符串已完成精确替换之后进行。日志一行的顺序：精确替换 → 通用规则（UUID、邮箱、JWT、Bearer、长串）→ 截断到 16 KB。调试 JSON 的顺序：对每个字符串值做精确替换 → 通用规则 → 截断 → `JSON.stringify` → 对最终文本再做一次精确替换 → `JSON.parse` 自检。最终文本这一遍若有替换导致 JSON 无法解析，就不复制原内容，改为复制 `{"error":"debug info withheld: redaction conflict"}` 并写一行日志。
- **统一出口（v2.8）**：所有交给 VS Code API 的文字都必须在**最后一步**经过同一个出口函数 `finalizeOutput(text, kind)`，kind 为 `log` / `clipboard` / `markdown` / `plain`。它对**最终文本**（所有本地化、Markdown 转义、JSON 序列化都已完成之后）再做一次精确替换，然后截断到 16 KB。覆盖的出口：OutputChannel 的每一行、剪贴板、悬停 `MarkdownString` 的原文、状态栏 `text` / `tooltip` / `name`、通知消息、QuickPick 的 label / description / detail。`markdown` 类型插入的标记写成 `\[REDACTED\]`，避免被当作链接语法。调试 JSON 在此之后仍做 `JSON.parse` 自检和冲突回退。任何代码不得绕过这个函数直接把字符串交给上述 API。
- **冲突回退的提示**：调试信息因冲突被替换为回退内容时，通知改用单独文案 `copyWithheld`（中文「调试信息含无法安全脱敏的内容，已改为占位信息，详情见日志」；英文「Debug info contained content that could not be safely redacted; a placeholder was copied. See the log.」），不显示普通的复制成功提示。读取剪贴板异常的 `code` 等属性时用 try 保护，任何异常都不得让命令的 Promise 被拒绝。
- **剪贴板上限（v2.9）**：`finalizeOutput` 对 `clipboard` 类型的整段文本上限为 256 KB（单个字符串值仍为 16 KB）。
- **命令不向宿主抛异常（v2.9）**：所有注册的命令处理函数外层包一层保护：捕获任何异常，经出口模块写一行脱敏日志（只记错误类型和白名单错误码），不 rethrow，命令的 Promise 正常结束。激活过程中的异常同样处理。
- **v2.10 补充**：出口模块自身的异步调用（如通知的 Promise 被拒绝）也要捕获并写一行脱敏日志，不得静默吞掉。ProviderMonitor 构造过程中任何一步抛异常时，已经创建的状态栏项、监听和计时器必须在抛出前全部 dispose（构造函数内部用 try/catch 回滚，或先创建资源再一次性登记）。
- **长度上限与性能**：任何单条日志消息、调试 JSON 中的任何单个字符串值，在脱敏前先截断到 16 KB（截断后追加 `…(truncated)`）。性能基准：100 KB 普通多行文本、登记 10 个值时，完整脱敏 < 50 ms；16 KB 无空白的单字段 < 50 ms（以 M 系列 Mac、Node 22 为准，测试中断言上限放宽到 200 ms 防抖动）。
- 日志：总控制器在启动时总是写一行（版本、生效集合，生效集合为空也写）；复制调试信息失败时写一行脱敏后的原因，再弹「查看日志」提示。

---

## 11. 旧设置迁移（migration.ts）

按层各执行一次：全局层以 `context.globalState` 的 `agentBattery.migratedV03.global` 标记；工作区层以 `context.workspaceState` 的 `agentBattery.migratedV03.workspace` 标记（每个工作区第一次打开时各迁移一次）。标记**在写入设置之前**置为 true，减少两个窗口同时首次启动时重复迁移（残余竞争可以接受：写入是幂等的，新 key 已有值不覆盖）。

| 旧 key | 新 key | 转换 |
| --- | --- | --- |
| `codexMonitor.refreshIntervalMinutes` | `agentBattery.refreshIntervalMinutes` | 原值 |
| `codexMonitor.warningThreshold` | `agentBattery.warningThreshold` | 原值 |
| `codexMonitor.criticalThreshold` | `agentBattery.criticalThreshold` | 原值 |
| `codexMonitor.pauseWhenUnfocused` | `agentBattery.pauseWhenUnfocused` | 原值 |
| `codexMonitor.codexHome` | `agentBattery.codex.home` | 原值 |
| `codexMonitor.showResetCountdown` | `agentBattery.display` | `off` → `battery`；`first` / `all` → `batteryCountdown` |
| `codexMonitor.displayMode` | — | 不迁移（电池固定显示剩余） |

- 用 `inspect()` 读取全局层和工作区层的值；只迁移用户实际设置过的层，并写回同一层；新 key 在该层已有值时不覆盖。新设置是 `window` 作用域，没有文件夹层：旧 key 的文件夹层值不迁移，在迁移日志里列出 key 名并注明「文件夹层，已跳过」。某个 key 写入失败时记一行日志（只写 key 名）并继续迁移其他 key。
- 不删除旧 key。迁移结果写一行日志（只写 key 名，不写值）。
- 迁移的映射逻辑写成纯函数，单独测试。
- 启动时如果 `vscode.extensions.getExtension('deric-local.my-codex-monitor')` 存在，弹一次信息提示（文案 `oldExtension`），用 globalState 的 `agentBattery.oldExtensionNotified` 记住（提示前先置为 true），只提示一次。这项检查与迁移相互独立：迁移失败不得跳过它。两个窗口同时首次启动时各提示一次属于可接受的残余竞争（globalState 在窗口间没有原子操作），不需要跨窗口协调；顺序启动必须只提示一次。

---

## 12. 必须有的测试

- 沿用 v1.3 §11 中 parse、scheduler、auth / codexHome、usageClient、redact 各组（路径调整到新目录）。
- **selection**：`["auto"]` + 检测结果；明确列表含未检测到的 id（照样显示）；未知 id 被忽略；`[]` 为空；`auto` 与具体 id 混合；顺序按 registry。
- **battery**：`drivingWindow` 三种取值在单窗口、双窗口下的选择；按「对已用百分比四舍五入」口径计算剩余并夹取（含 §7.2 列出的四个半点例子，从 provider 输入一路断言到状态栏文字和悬停表格）；图标 ID `ab-battery-0` 和 `ab-battery-100` 的边界。
- **format**：第 7.2 节表格每一格（含 stale、已触顶、错误、手动刷新中）在中英两种语言下的文字；7.3 颜色规则；悬停表格（单窗口、双窗口、无 resetAt、stale、触顶）；中英时间格式。
- **i18n**：两种语言的 key 集合完全相同；`{n}` 参数替换。
- **migration**：七条映射；全局层和工作区层分别迁移、各自标记；文件夹层值被跳过并记日志；新 key 已有值不覆盖；只执行一次；某个 key 写入失败不影响其他 key 和旧扩展提示。
- **v2.4 回归**（对应 Review 1 的问题）：
  - 未选 provider 在显式列表和打开选择器时，`open` / 读取正文 / 读取 config.toml 各为 0 次；auto 和选择器的 detect 只调用 stat/access；
  - 路径段为合成 UUID、合成邮箱（含非 ASCII 本地部分）时，日志和调试 JSON 中都不出现原值，普通路径保持 `~/.codex`；
  - auto 模式下删除凭证 → 防抖后移出生效集合、移除状态栏项和 watcher，此后 0 次凭证读取；
  - 详情列表打开时换号并首次失败 → 列表中不再有旧账号数据；provider 被移除 → 分组消失；
  - 连续两次 network 后一次 401 → 不出现重新登录提示；连续三次 401 → 出现；
  - 中文、无 plan 时悬停标题为 `**Codex 用量**`；英文模式调试 JSON 的错误文字为英文；`1 minute` 单数；
  - 失焦暂停时文件事件 → 0 次请求，回到前台后正好 1 次；在途请求中收到文件事件 → 请求结束时立即补刷 1 次；
  - `agents: []` 启动时仍有启动日志；复制失败写一行日志。
- **v2.5 回归**（对应 Review 1 复查）：
  - fetch 已经 open 凭证文件、尚未读取正文时取消选择 → 正文读取 0 次、文件句柄已关闭、请求 0 次；回退读取 config.toml 之前取消 → config.toml 读取 0 次；
  - 账号 ID 同时出现在 codexHome 路径中，在 HTTP 响应返回之前复制调试信息 → 原值命中 0 次；
  - auto 模式删除后的重新检测尚未返回时，文件被重建并发出 create → provider 不被移除（或在防抖后被重新检测并保留），电池和 watcher 保持，之后正常请求。
- **v2.6 回归**（对应 Review 1 第二次复查）：
  - 两个登记值交叉重叠（如 `acct-probe` 与 `probe-next` 落在 `acct-probe-next` 中，两种登记顺序）、自重叠（`ababa` / `abababa`）→ 输出中不残留任何原值片段，断言完整输出字符串；
  - 路径段 `合成名@示例.test:1` 这类非 ASCII 域名 + 尾随标点的邮箱 → 日志和调试剪贴板中命中 0 次；附录 C 的三条普通路径逐字不变；
  - open 拿到句柄后立即取消 → 句柄上的 `stat` 0 次、正文读取 0 次、关闭 1 次；
  - 性能：上面两条基准各一个测试；超长值被截断并带 `…(truncated)`。
- **v2.7 回归**（对应 Review 1 最终复查）：
  - 登记合成账号 ID 后，让缺文件错误的路径足够长、使 16 KB 边界落在 ID 中间 → 日志和调试剪贴板中该 ID 的任何 8 字符片段命中 0 次；源码中 provider 和凭证读取层没有截断逻辑；
  - 登记含 `\"` 或 `\\` 转义序列的值，使它只在 `JSON.stringify` 之后才完整出现 → 剪贴板原始文本中命中 0 次，且复制内容仍能被 `JSON.parse`，或按规则退回为 withheld 提示；
  - A 成功（剩余 87%）后切到 B，B 的请求已发出但未返回 → 状态栏、已打开的详情、调试快照中 A 的数值命中 0 次，状态栏为加载中；
  - 凭证没有 account_id 和 chatgpt_account_id 时换成 B 的 token，首次请求网络错误 → 请求结束后三处都没有 A 的数值；同一 token 下的瞬时失败仍复用旧快照（stale）。
- **v2.8 回归：统一出口的「全出口探针」测试**：
  - 假 vscode 记录交给上面所有出口 API 的每一个字符串（含 MarkdownString 原文、剪贴板、通知、QuickPick 各字段、状态栏各字段、OutputChannel 每一行）；
  - 依次登记一组合成敏感值，每个值含一种会被某一层转义或改写的字符：`_` `*` `` ` `` `[` `]` `\\` `"` `<` `>` `&` `|` `#` 以及换行；把它们放进路径、错误详情、套餐名等所有可能被拼接的位置，跑完成功、失败、缺文件、换号、复制调试信息、打开详情和悬停的完整流程；
  - 断言：所有出口记录中，每个登记值的原值命中 0 次；悬停 Markdown 不超过 16 KB 加截断标记；冲突回退时通知是 `copyWithheld`；剪贴板读取属性抛异常时命令正常结束。
  - 静态检查测试：在 src/ 中搜索对 `appendLine` / `info` / `warn` / `error` / `writeText` / `showInformationMessage` / `showWarningMessage` / `showErrorMessage` / `new MarkdownString` / `.tooltip =` / `.text =` 的调用，除了 `finalizeOutput` 所在的出口模块，其余调用的参数必须来自 `finalizeOutput`（允许用白名单列出固定文案的调用点，白名单写在测试里）。
- **icons**：生成脚本对同样输入生成字节一致的 woff；package.json 中正好 101 个 `ab-battery-*`，码位连续；另有 3 个 `ab-agent-*`，码位 U+E100–U+E102；`--check` 在不一致时失败；grok 字形在圆环中心点的非零环绕数为 0（镂空），在圆环上一点不为 0；三个 Agent 字形的包围盒高度与电池外框一致（误差 ≤ 1 个字体单位）。
- **v2.9 回归**：剩余 98% → `ab-battery-98`（删除旧的「98 → 100」断言）；0、1、50、99、100 的边界；`agentLabel` 两种取值 × 有无 iconId 的标签输出；text 模式的标签；`accessibilityInformation` 中英文；剪贴板 200 KB 合法 JSON 原样复制、超过 256 KB 时走占位；六个命令处理函数里各注入一次异常 → Promise 正常结束、日志 1 行、合成敏感值 0 命中；全出口探针的特殊字符增加制表符和回车。
- **agentBattery 冒烟测试**（假 vscode，沿用 v1.3 的 `Module._load` 方式）：`auto` 下只为检测到的 provider 建状态栏项；改设置把 codex 移出后状态栏项被移除且不再发请求；`[]` 时显示占位项；状态栏项从不设置 backgroundColor；warning / critical 时 `color` 为对应 ThemeColor；调试信息里没有 token 与账号 ID；dispose 后无残留计时器。

---

## 13. 验收

- `npm test` 全部通过，进程几秒内自行退出。
- `npm run package` 先运行 `npm run icons -- --check`，再测试、打包，生成 `agent-battery-0.3.0.vsix`，过程中没有交互提问；包内有 `images/battery-icons.woff` 和 `THIRD_PARTY_NOTICES.md`，没有 `scripts/`、`images/battery-icons/`、`assets/`、`src/`、`test/`；包大小 < 300 KB。
- README：`README.md`（英文）和 `README.zh-CN.md`（中文）内容对应，互相链接。包含：一句话介绍；状态栏示意（先用占位图片路径 `docs/images/statusbar.png`，由用户之后补截图）；支持的 Agent（本版 Codex，后续 Claude Code、Grok、WorkBuddy）；从 vsix 安装的命令（`agent-battery-0.3.0.vsix`）；全部设置项表格（与 §3.2 一致，列为：键名、类型、默认值、说明）；颜色与阈值说明（无背景色块）；隐私与安全（凭证只读、不刷新 token、未选中的 Agent 不读取、日志和调试信息脱敏、零运行时依赖）；从 My Codex Monitor 迁移的说明；商标声明；许可。删除所有关于 `my-codex-monitor-0.2.0.vsix`、旧设置名、背景色的内容。
- `dependencies` 为空。
- 全仓库没有对任何凭证文件的写操作，没有使用 refresh token。

---

## 附录 B：Codex provider 的凭证、接口与解析（沿用 v1.3 第 4–6 节原文）

以下内容在 v2.0 中继续有效，代码位于 `src/providers/codex/`。与正文冲突时以正文为准。

### 4. 凭证读取（providers/codex/auth.ts、codexHome.ts）

#### 4.1 目录

优先级：设置 `agentBattery.codex.home`（trim 后非空）→ 环境变量 `CODEX_HOME`（trim 后非空）→ `os.homedir() + "/.codex"`。
开头的 `~` 或 `~/` 展开为主目录，结果转绝对路径。另提供 `tildify(path)`：主目录前缀替换为 `~`，用于日志和调试信息。

#### 4.2 auth.json 结构（来自 openai/codex 的 `AuthDotJson`）

```json
{
  "auth_mode": "chatgpt",
  "OPENAI_API_KEY": null,
  "tokens": { "id_token": "<JWT>", "access_token": "<JWT>", "refresh_token": "...", "account_id": "..." },
  "last_refresh": "2026-12-01T00:00:00Z"
}
```

#### 4.3 结果类型

```ts
type CredentialResult =
  | { kind: 'ok'; accessToken: string; accountId?: string }
  | { kind: 'not_logged_in'; detail: string }
  | { kind: 'keyring'; store: string }
  | { kind: 'api_key' }
  | { kind: 'corrupt'; detail: string };
```

#### 4.4 判定顺序（`readCredentials(codexHome)`）

1. `auth.json` 不存在（ENOENT / ENOTDIR）：读 `config.toml`，若顶层 `cli_auth_credentials_store` 为 `keyring` 或 `auto` → `keyring`；否则 → `not_logged_in`（detail：`未找到 <tildify 后的路径>`，例如 `未找到 ~/.codex/auth.json`）。
2. 不是普通文件，或大于 1 MB（1024×1024 字节）→ `corrupt`。
3. 不是合法 JSON，或顶层不是对象 → `corrupt`。
4. `auth_mode`（不分大小写）为 `apikey` → `api_key`。
5. `tokens.access_token` 为空：若 `OPENAI_API_KEY` 非空 → `api_key`；否则 → `not_logged_in`。
6. 否则 → `ok`。`accountId` 取 `tokens.account_id`；缺失时 base64url 解码 `tokens.id_token` 的 payload，取 `["https://api.openai.com/auth"].chatgpt_account_id`；仍取不到则为 `undefined`（照常请求，只是不发账号头）。不校验 JWT 签名。

`config.toml` 规则：只看第一个以 `[` 开头的行之前的内容；匹配 `^\s*cli_auth_credentials_store\s*=\s*["']([A-Za-z_-]+)["']`（多行模式），结果转小写。注释行不算。

---

### 5. 用量接口（providers/codex/usageClient.ts）

#### 5.1 请求

- `GET https://chatgpt.com/backend-api/wham/usage`（常量 `USAGE_URL`）
- 请求头：
  - `Authorization: Bearer <accessToken>`
  - `Accept: application/json`
  - `User-Agent: my-codex-monitor/<版本> (vscode <vscode.version>)`
  - `ChatGPT-Account-Id: <accountId>`（仅当有值）
- 整体超时 15 秒（连接 + 等待 + 下载合计）；响应体上限 256 KB（超过立即中止）。
- 函数签名建议：`fetchUsage(creds, { userAgent, timeoutMs?, maxBytes?, request?, url?, signal? }): Promise<FetchOutcome>`。`request` / `url` 只供测试注入。`signal`（AbortSignal）触发时立即返回 network「已取消」，并按下一条完成清理。调用方必须独占这个 signal（不与其他代码共用），否则别的监听器可能拦截 abort 事件。函数**永不 reject**，所有失败都以返回值表示。
- 返回失败结果之前，必须销毁 request 和已收到的 response；所有分支都要清理计时器；错误处理代码本身不得抛出（读取 `err.code` 也要放在 try/catch 里）。

#### 5.2 结果分类

```ts
type FetchOutcome =
  | { ok: true; status: number; body: unknown; ms: number }
  | { ok: false; kind: 'auth' | 'network' | 'transient_http' | 'http' | 'schema'; status?: number; message: string; ms: number };
```

| 情况 | kind | message |
| --- | --- | --- |
| 2xx 且 JSON 合法 | ok | — |
| 401 / 403 | `auth` | `HTTP 401` 等 |
| 429 或 ≥ 500 | `transient_http` | `HTTP 503` 等 |
| 其他非 2xx | `http` | `HTTP 404` 等 |
| 2xx 但不是 JSON | `schema` | `响应不是合法的 JSON` |
| 超过 256 KB | `schema` | `响应超过 256 KB` |
| 超时 | `network` | `请求超时（15 秒）` |
| DNS / 连接 / TLS 错误 | `network` | `err.code` 是字符串且匹配 `^[A-Z][A-Z0-9_]{1,63}$` 时用它（如 `ECONNREFUSED`、`ENOTFOUND`、`CERT_HAS_EXPIRED`），否则 `请求失败` |
| 响应未完整结束就断开 | `network` | 同上规则取错误码，取不到时为 `连接中断` |

message 里绝不能出现 token。

#### 5.3 响应样例（字段来自 openai/codex 的 `RateLimitStatusPayload`）

```json
{
  "plan_type": "plus",
  "rate_limit": {
    "allowed": true,
    "limit_reached": false,
    "primary_window":   { "used_percent": 12, "limit_window_seconds": 18000,  "reset_after_seconds": 12000,  "reset_at": 1796224800 },
    "secondary_window": { "used_percent": 35, "limit_window_seconds": 604800, "reset_after_seconds": 334800, "reset_at": 1796547600 }
  },
  "credits": { "has_credits": false, "unlimited": false, "balance": null },
  "additional_rate_limits": []
}
```

`primary_window` / `secondary_window` 可能为 `null` 或缺失。

注意：primary / secondary 只表示接口里的位置，不代表 5h / 7d。部分套餐的接口只返回一个 7 天窗口（`primary_window`），`secondary_window` 为 null。所以标签必须按秒数生成，不能按位置写死。

---

### 6. 解析（providers/codex/parse.ts）

```ts
interface UsageWindow { usedPercent: number; windowSeconds?: number; resetAt?: number /* ms */; label: string; longLabel: string }
interface UsageSnapshot { plan?: string; primary?: UsageWindow; secondary?: UsageWindow; limitReached: boolean; fetchedAt: number; fieldNames: string[] }
class SchemaError extends Error {}
parseUsage(body: unknown, now: number): UsageSnapshot
```

- 数字字段接受 number 或数字字符串；`used_percent` 夹到 0–100；缺 `used_percent` 的窗口视为不存在。
- `resetAt`：`reset_at > 0` 时用它（> 1e12 视为毫秒，否则 ×1000）；否则若有 `reset_after_seconds ≥ 0`，用 `now + 它×1000`；都没有则 undefined。
- 标签按 `limit_window_seconds`：整天 → `${d}d` / `${d} 天`；整小时 → `${h}h` / `${h} 小时`；其他 → `${round(s/60)}m` / `${m} 分钟`。秒数缺失时 primary 用 `5h` / `5 小时`，secondary 用 `7d` / `7 天`。
- `limitReached = rate_limit.limit_reached === true || rate_limit.allowed === false`。
- `plan`：非空字符串才取。
- `fieldNames`：顶层键（排序）+ `rate_limit.` 前缀的子键（排序），只含键名。
- 抛 `SchemaError` 的情况：body 不是对象；没有对象类型的 `rate_limit`；两个窗口都无效。

---

## 附录 C：沿用 v1.3 的通用规则

与正文冲突时以正文为准。「Codex」读作「该 provider」，`codexHome` 读作该 provider 的 `watchTargets()`。

### 中文时间、套餐名与转义规则（v1.3 §7.4）

- 没有 plan 时标题只有 `**Codex 用量**`。剩余模式下表头第二列是 `剩余`，数值为剩余百分比。没有 resetAt 时重置列写 `未知`。
- 套餐显示名：free→Free, go→Go, plus→Plus, pro→Pro, prolite→Pro Lite, promax→Pro Max, team→Team, business→Business, enterprise→Enterprise, edu→Edu；其他值匹配 `^[a-z0-9_]{1,32}$` 时原样显示，否则显示 `其他`。
- 插入表格或正文的外部字符串需转义 `\ | * _ ` [ ] < >`（前面加 `\`）。
- 绝对时间：同一天 `今天 HH:MM`；次日 `明天 HH:MM`；其他 `M月D日 HH:MM`（本地时区）。
- 相对时间：≤ 0 → `即将重置`；< 1 分钟 → `不到 1 分钟后`；< 1 小时 → `N 分钟后`；< 1 天 → `H 小时 M 分后`（M 为 0 时 `H 小时后`）；否则 `D 天 H 小时后`（H 为 0 时 `D 天后`）。

#### 8.2 瞬时失败与旧数据

- 每次失败连续失败数 +1。
- **瞬时失败**且有上次成功数据且连续失败数 < 3 → 状态为 `ok` + `stale`（继续显示旧数据）；否则进入 error 态。
- 「上次成功数据」只在同一账号内有效：本次读到的 accountId 与旧数据记录的 accountId 都存在且不同时，立即丢弃旧数据。accountId 只保存在内存里，绝不输出。

#### 8.3 计时

- 间隔 = `refreshIntervalMinutes`（夹到 1–60）× 60 000 ms。
- 下次延迟：成功或非瞬时失败 → 间隔；瞬时失败 → `min(间隔 × 2^n, max(30 分钟, 间隔))`，n = 连续失败数（上限 10）。5 分钟间隔下依次为 10、20、30、30 分钟。
- 401 / 403 不加长间隔（Codex 刷新 token 后马上能恢复）。
- 维护 `nextDueAt`；用 `setTimeout` 计时。
- `pauseWhenUnfocused` 为 true 且窗口失焦：不设计时器。重新聚焦：`nextDueAt` 未设置或已到期 → 立即刷新；否则按剩余时间计时。
- 修改刷新间隔：`nextDueAt = 上次尝试时间 + 新间隔`，重新计时。
- 倒计时开启时，另设一个每 60 秒只重新渲染、不发请求的计时器；窗口失焦且开启了暂停时停止它，回到前台时立即重渲染一次再恢复；（v2.0 中此计时器改由第 8 节的 AgentBattery 统一维护）；dispose 时清理。
- **同一时刻最多一个请求**：刷新进行中再次调用直接返回同一个 Promise。刷新结束后（finally）重新计时并渲染。

#### 8.4 文件监听

`vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(codexHome), 'auth.json'))`，监听 change / create / delete，防抖 2 秒后刷新。目录设置变化时重建监听。

请求进行中收到文件事件时，记一次「待补刷」，当前请求结束后最多补刷一次；补刷开始时清除尚未触发的防抖计时器，把此前收到的事件一并消费。

#### 8.5 启动

`activate` → 创建 Monitor → 注册命令和监听 → 渲染 loading → 立即刷新一次（不管窗口是否聚焦）。所有资源放进 `context.subscriptions`；dispose 时清理所有计时器和监听，并通过 AbortSignal 取消在途请求；dispose 之后不再更新状态、不再补刷。

### 10. 日志与脱敏

- `vscode.window.createOutputChannel('Agent Battery', { log: true })`。
- 记录：启动（版本、`tildify` 后的目录）、每次成功摘要（原因、状态码、耗时、各窗口百分比）、每次失败（标签、详情、连续第几次）、设置变化、阈值被交换。
- `redact(text)`：把 `Bearer <任意非空白>` 换成 `Bearer [REDACTED]`；把 `eyJ...` 形式的 JWT 换成 `[REDACTED]`；把 ≥ 40 位的 `[A-Za-z0-9_-]` 串换成 `[REDACTED]`。邮箱（本地部分和域名都不含 `/`、`@` 和空白，且域名以 2 个及以上字母的顶级域结尾）换成 `[REDACTED]`。普通中文日志，以及 `~/.codex/auth.json`、`~/work/pkg@1.2.3/auth.json`、`~/work/@scope/pkg/auth.json` 这类路径保持原样。

---

## 附录 D：修订记录

| 版本 | 来源 | 修改 |
| --- | --- | --- |
| v1.0 | 初版 | — |
| v1.1 | 任务 2b（指挥授权） | §4.4 路径用 tildify 显示；§5.1 失败前销毁请求和响应、错误处理不得抛出；§5.2 TLS 错误码与中途断开 |
| v1.2 | 任务 4b（指挥授权） | §5.1 signal 取消；§7.2 剩余显示值、触顶优先于 stale；§7.4 套餐名白名单；§8.2 旧数据限同一账号；§8.4 补刷最多一次；§8.5 dispose 取消在途请求；§9 先脱敏再序列化、键名白名单、JSON 自检；§10 邮箱规则 |
| v1.3 | 任务 5（指挥授权） | §1、§3.2 新增 `showResetCountdown`，版本 0.2.0；§5.1 signal 由调用方独占；§5.3 primary/secondary 只是位置（部分套餐只有一个 7 天窗口）；§7.2 倒计时格式；§8.3 60 秒重渲染计时器；§11 倒计时测试；§12 包名随版本 |
| v2.0 | v0.3 规划（指挥授权，2026-12-03） | 改名 Agent Battery；provider 架构；选择显示哪些 Agent；电池图标 101 档与前景色；中英双语；旧设置迁移；v1.3 归档 |
| v2.3 | 任务 9 规格疑问（指挥授权，2026-12-03，依据用户确认的效果图） | §1、§7.1 每个 provider 拆成「字母 + 电池」主项和倒计时项两个状态栏项，字母和电池一起变色、无背景色块；§3.2 display 默认 battery；§5 失败结果也可带 accountKey；§8 触顶恢复倒计时也触发每分钟重绘 |
| v2.4 | 任务 9 审查（指挥授权，2026-12-03，依据 Review 1 报告） | §3.2 设置改为 window 作用域；§5 detect 只做存在性检查、不读文件内容；§6.1 检测入口、auto 模式删除凭证后重新检测、检测代次；§7.4 单独统计连续 auth_expired；§7.5 详情列表实时更新；§8 失焦时文件事件只记待刷新、在途请求结束立即补刷；§9 `1 minute`；§10 调试文字随界面语言、路径脱敏、redact 增加 UUID 和非 ASCII 邮箱、启动日志和复制失败日志；§11 按层迁移标记、跳过文件夹层、旧扩展提示独立 |
| v2.5 | 任务 9b 复查（指挥授权，2026-12-03，依据 Review 1 复查报告） | §5 ProviderContext 增加 registerSecret、取消信号传到凭证读取层、读到凭证立即登记敏感值；§6.1 文件事件使在途的删除后检测过期；§11 双窗口并发首次启动各提示一次可以接受；§12 v2.5 回归测试 |
| v2.6 | 任务 9c 复查（指挥授权，2026-12-03，依据 Review 1 第二次复查报告） | §5 替换集合改为内存保存原值、取消指纹；§10 邮箱规则支持非 ASCII 域名和尾随标点、线性实现、路径段任意位置含邮箱整段替换、重叠区间合并替换、16 KB 截断与性能基准；§12 v2.6 回归测试 |
| v2.7 | 任务 9d 最终复查（指挥授权，2026-12-03，依据 Review 1 最终复查报告） | §5 ProviderContext 增加 reportAccount、accountKey 回退到 token、读到凭证即比较账号、旧数据只在账号相同时复用；§10 截断只能在精确替换之后、调试 JSON 最终文本再做一次精确替换；§12 v2.7 回归测试 |
| v2.8 | 任务 9e 复查（指挥授权，2026-12-03，依据 Review 1 复查报告） | §10 统一出口 finalizeOutput（所有 VS Code 文字出口的最后一步再做精确替换和截断）、Markdown 标记转义、冲突回退专用提示 copyWithheld、剪贴板异常保护；§12 全出口探针测试与静态检查 |
| v2.9 | 任务 10（指挥授权，2026-12-03） | §3.2 新增 agentLabel；§3.3、§4 Agent 图标字形（codex / claude / grok）、来源与第三方声明；§5 Provider 增加 iconId；§7.2 标签规则、accessibilityInformation、101 档精确选取；§10 剪贴板上限 256 KB、命令不向宿主抛异常；§12 icons 与 v2.9 回归；§13 打包前校验图标、THIRD_PARTY_NOTICES、README 要求 |
| v2.10 | 任务 10 审查（指挥授权，2026-12-03） | §7.2 电池档位统一为对已用百分比四舍五入（消除与 v2.9 新增条目的口径冲突）；§10 出口自身异常要记日志、Monitor 构造失败时回滚已建资源；§12 半点边界测试；§13 README 设置表增加类型列 |
