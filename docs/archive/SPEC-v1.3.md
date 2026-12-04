# My Codex Monitor — 实现规格 v1.3

本文件是给实现者（Codex）的唯一规格来源。所有显示文字必须与本文**逐字一致**（包括空格和 `·`）。

---

## 1. 目标与非目标

做：状态栏常驻显示 5h / 7d 已用百分比；阈值变色；悬停面板显示套餐、重置时间、更新时间；自动 + 手动刷新；状态栏重置倒计时；7 个设置项；4 条命令。

不做：登录、刷新 token、修改 Codex 配置；`additional_rate_limits` / `credits` 展示；历史曲线；通知；发布到 Marketplace。

---

## 2. 文件结构

```text
my-codex-monitor/
├── AGENTS.md
├── docs/SPEC.md
├── package.json
├── tsconfig.json
├── .vscodeignore
├── LICENSE              # MIT, Copyright (c) 2026 Yida Liu
├── README.md
├── src/
│   ├── extension.ts     # activate()：创建 Monitor 并 start()
│   ├── monitor.ts       # 组装：刷新流程、调度、命令、监听（依赖 vscode）
│   ├── statusBar.ts     # 把 render() 结果应用到 StatusBarItem（依赖 vscode）
│   ├── auth.ts          # 读 auth.json / config.toml（依赖 fs）
│   ├── usageClient.ts   # HTTPS 请求（依赖 https）
│   ├── codexHome.ts     # 纯函数：凭证目录
│   ├── parse.ts         # 纯函数：JSON → UsageSnapshot
│   ├── format.ts        # 纯函数：严重度、状态栏文字、悬停 Markdown
│   ├── scheduler.ts     # 纯函数：退避、到期判断
│   └── redact.ts        # 纯函数：脱敏
└── test/                # *.test.ts，node:test + node:assert/strict
```

---

## 3. package.json 要点

```jsonc
{
  "name": "my-codex-monitor",
  "displayName": "My Codex Monitor",
  "version": "0.2.0",
  "publisher": "deric-local",
  "license": "MIT",
  "private": true,
  "engines": { "vscode": "^1.85.0" },
  "main": "./out/src/extension.js",
  "activationEvents": ["onStartupFinished"],
  "extensionKind": ["ui"],
  "scripts": {
    "compile": "tsc -p .",
    "test": "npm run compile && node --test \"out/test/**/*.test.js\"",
    "package": "npm test && vsce package --allow-missing-repository"
  },
  "devDependencies": {
    "@types/node": "~22.20.0",
    "@types/vscode": "~1.85.0",
    "@vscode/vsce": "^4.1.1",
    "typescript": "~5.9.3"
  }
}
```

`tsconfig.json`：`target ES2022`、`module commonjs`、`rootDir "."`、`outDir "out"`、`strict true`、`include ["src/**/*.ts","test/**/*.ts"]`。

`.vscodeignore` 至少排除：`src/**`、`test/**`、`out/test/**`、`node_modules/**`、`tsconfig.json`、`**/*.map`、`**/*.ts`、`*.vsix`。

### 3.1 命令（`contributes.commands`，category 均为 `Codex Monitor`）

| command | title | 行为 |
| --- | --- | --- |
| `codexMonitor.refresh` | 立即刷新 | 手动刷新；状态栏点击绑定它 |
| `codexMonitor.showLog` | 显示日志 | 显示 Output 里的 `Codex Monitor` 日志通道 |
| `codexMonitor.copyDebugInfo` | 复制调试信息 | 见第 9 节 |
| `codexMonitor.openSettings` | 打开设置 | `workbench.action.openSettings` 参数 `@ext:deric-local.my-codex-monitor` |

### 3.2 设置项（`contributes.configuration`，title `Codex Monitor`）

| key | type | default | 约束 / 说明 |
| --- | --- | --- | --- |
| `codexMonitor.refreshIntervalMinutes` | number | 5 | minimum 1, maximum 60；代码里再夹一次，非数字按 5 |
| `codexMonitor.warningThreshold` | number | 80 | 1–100；非数字按 80 |
| `codexMonitor.criticalThreshold` | number | 95 | 1–100；非数字按 95；若 < warning 则两者交换并 `log.warn` |
| `codexMonitor.displayMode` | string enum `used` / `remaining` | `used` | 其他值按 `used` |
| `codexMonitor.pauseWhenUnfocused` | boolean | true | 只有显式 `false` 才关闭 |
| `codexMonitor.showResetCountdown` | string enum `off` / `first` / `all` | `first` | 状态栏是否在百分比后显示重置倒计时：`first` 只给第一个窗口，`all` 每个窗口都显示，`off` 不显示；其他值按 `first` |
| `codexMonitor.codexHome` | string | `""` | 凭证目录；留空走第 4.1 节 |

设置变化后**立即生效**（重新渲染、重排计时器；目录变化时重建文件监听并立即刷新）。

---

## 4. 凭证读取（auth.ts / codexHome.ts）

### 4.1 目录

优先级：设置 `codexMonitor.codexHome`（trim 后非空）→ 环境变量 `CODEX_HOME`（trim 后非空）→ `os.homedir() + "/.codex"`。
开头的 `~` 或 `~/` 展开为主目录，结果转绝对路径。另提供 `tildify(path)`：主目录前缀替换为 `~`，用于日志和调试信息。

### 4.2 auth.json 结构（来自 openai/codex 的 `AuthDotJson`）

```json
{
  "auth_mode": "chatgpt",
  "OPENAI_API_KEY": null,
  "tokens": { "id_token": "<JWT>", "access_token": "<JWT>", "refresh_token": "...", "account_id": "..." },
  "last_refresh": "2026-12-01T00:00:00Z"
}
```

### 4.3 结果类型

```ts
type CredentialResult =
  | { kind: 'ok'; accessToken: string; accountId?: string }
  | { kind: 'not_logged_in'; detail: string }
  | { kind: 'keyring'; store: string }
  | { kind: 'api_key' }
  | { kind: 'corrupt'; detail: string };
```

### 4.4 判定顺序（`readCredentials(codexHome)`）

1. `auth.json` 不存在（ENOENT / ENOTDIR）：读 `config.toml`，若顶层 `cli_auth_credentials_store` 为 `keyring` 或 `auto` → `keyring`；否则 → `not_logged_in`（detail：`未找到 <tildify 后的路径>`，例如 `未找到 ~/.codex/auth.json`）。
2. 不是普通文件，或大于 1 MB（1024×1024 字节）→ `corrupt`。
3. 不是合法 JSON，或顶层不是对象 → `corrupt`。
4. `auth_mode`（不分大小写）为 `apikey` → `api_key`。
5. `tokens.access_token` 为空：若 `OPENAI_API_KEY` 非空 → `api_key`；否则 → `not_logged_in`。
6. 否则 → `ok`。`accountId` 取 `tokens.account_id`；缺失时 base64url 解码 `tokens.id_token` 的 payload，取 `["https://api.openai.com/auth"].chatgpt_account_id`；仍取不到则为 `undefined`（照常请求，只是不发账号头）。不校验 JWT 签名。

`config.toml` 规则：只看第一个以 `[` 开头的行之前的内容；匹配 `^\s*cli_auth_credentials_store\s*=\s*["']([A-Za-z_-]+)["']`（多行模式），结果转小写。注释行不算。

---

## 5. 用量接口（usageClient.ts）

### 5.1 请求

- `GET https://chatgpt.com/backend-api/wham/usage`（常量 `USAGE_URL`）
- 请求头：
  - `Authorization: Bearer <accessToken>`
  - `Accept: application/json`
  - `User-Agent: my-codex-monitor/<版本> (vscode <vscode.version>)`
  - `ChatGPT-Account-Id: <accountId>`（仅当有值）
- 整体超时 15 秒（连接 + 等待 + 下载合计）；响应体上限 256 KB（超过立即中止）。
- 函数签名建议：`fetchUsage(creds, { userAgent, timeoutMs?, maxBytes?, request?, url?, signal? }): Promise<FetchOutcome>`。`request` / `url` 只供测试注入。`signal`（AbortSignal）触发时立即返回 network「已取消」，并按下一条完成清理。调用方必须独占这个 signal（不与其他代码共用），否则别的监听器可能拦截 abort 事件。函数**永不 reject**，所有失败都以返回值表示。
- 返回失败结果之前，必须销毁 request 和已收到的 response；所有分支都要清理计时器；错误处理代码本身不得抛出（读取 `err.code` 也要放在 try/catch 里）。

### 5.2 结果分类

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

### 5.3 响应样例（字段来自 openai/codex 的 `RateLimitStatusPayload`）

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

## 6. 解析（parse.ts）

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

## 7. 状态与渲染（format.ts / statusBar.ts）

### 7.1 视图状态

```ts
type ErrorKind = 'not_logged_in' | 'keyring' | 'api_key' | 'auth_expired' | 'network' | 'api_error';
type ViewState =
  | { kind: 'loading' }
  | { kind: 'ok'; snapshot: UsageSnapshot; stale?: { error: ErrorKind; message: string } }
  | { kind: 'error'; error: ErrorKind; detail?: string; consecutiveFailures: number };
render(state, { mode, thresholds }, now): { text: string; tooltip: string; background?: 'warning' | 'error' }
```

`render` 是纯函数；`statusBar.ts` 只负责：`text` 赋值、`tooltip` 包成 `new vscode.MarkdownString(...)`、`background` 映射到 `new vscode.ThemeColor('statusBarItem.errorBackground' | 'statusBarItem.warningBackground')`。
StatusBarItem：`createStatusBarItem('codexMonitor.status', Right, 100)`，`name = 'Codex Monitor'`，`command = 'codexMonitor.refresh'`。

### 7.2 状态栏文字（逐字）

| 情况 | text | background |
| --- | --- | --- |
| loading | `$(sync~spin) Codex` | 无 |
| ok，已用模式 | `$(pulse) 5h 12% · 7d 35%` | 见 7.3 |
| ok，剩余模式 | `$(pulse) 5h 剩 88% · 7d 剩 65%` | 见 7.3 |
| ok，只有一个窗口 | `$(pulse) 7d 35%` | 见 7.3 |
| ok + stale | 图标换成 `$(history)`，其余不变 | 见 7.3 |
| ok + 已触顶 | 图标换成 `$(error)`，末尾加 ` · <时间> 恢复`（同时 stale 时也用 `$(error)`，悬停里两段说明都保留） | error |
| not_logged_in | `$(account) Codex 未登录` | 无 |
| keyring | `$(key) Codex 凭证在钥匙串` | 无 |
| api_key | `$(circle-slash) Codex API Key 模式` | 无 |
| auth_expired | `$(warning) Codex 凭证过期` | warning |
| network | `$(cloud-offline) Codex 网络错误` | 无 |
| api_error | `$(question) Codex 接口异常` | warning |

- 窗口顺序固定 primary 在前；已用显示值 = `Math.round(usedPercent)`；剩余显示值 = 100 − 已用显示值（两者相加恒为 100）。
- 重置倒计时：`showResetCountdown` 不为 `off`、未触顶、该窗口有 `resetAt` 且晚于 now 时，在该窗口的百分比后加 ` (<倒计时>)`（前面一个半角空格，半角括号）。`first` 只给第一个显示的窗口加，`all` 每个窗口都加。倒计时一律向下取整：≥ 1 天 `6d20h`（小时为 0 时 `6d`）；≥ 1 小时 `2h13m`（分钟为 0 时 `2h`）；≥ 1 分钟 `45m`；不到 1 分钟 `<1m`。例：`$(pulse) 7d 剩 94% (6d20h)`、`$(pulse) 5h 12% (2h13m) · 7d 35%`。已触顶时不加倒计时（末尾已有「恢复」时间）。上表中的状态栏文字都是 `off` 时的形式，开启倒计时后在其基础上追加。
- 触顶时间：取 `usedPercent ≥ 100` 的窗口里最晚的 `resetAt`；没有用满的窗口则在所有窗口里取最晚的；都没有 resetAt 就不加后缀。格式：与 now 同一天 `HH:MM`，否则 `M/D HH:MM`（月日不补零）。
- 手动刷新期间，把当前 text 开头的 `$(...)` 换成 `$(sync~spin)`。

### 7.3 严重度

- `limitReached` → critical。
- 否则取两个窗口已用的最大值：≥ critical → critical；≥ warning → warning；否则 normal。
- critical → background `error`；warning → `warning`；normal → 无。

### 7.4 悬停 Markdown（ok 状态）

```
**Codex 用量** · Plus

| 窗口 | 已用 | 重置时间 |
| :-- | --: | :-- |
| 5 小时 | 12% | 今天 15:20（3 小时 20 分后） |
| 7 天 | 35% | 12月6日 09:00（3 天 21 小时后） |

**已触顶**：额度恢复前，Codex 的请求会被拒绝。          ← 仅触顶时，后接空行

最近一次刷新失败（网络错误：ETIMEDOUT），以上数据来自 12:00。   ← 仅 stale 时，后接空行

更新于 12:00:00 · 点击状态栏立即刷新
```

- 没有 plan 时标题只有 `**Codex 用量**`。剩余模式下表头第二列是 `剩余`，数值为剩余百分比。没有 resetAt 时重置列写 `未知`。
- 套餐显示名：free→Free, go→Go, plus→Plus, pro→Pro, prolite→Pro Lite, promax→Pro Max, team→Team, business→Business, enterprise→Enterprise, edu→Edu；其他值匹配 `^[a-z0-9_]{1,32}$` 时原样显示，否则显示 `其他`。
- 插入表格或正文的外部字符串需转义 `\ | * _ ` [ ] < >`（前面加 `\`）。
- 绝对时间：同一天 `今天 HH:MM`；次日 `明天 HH:MM`；其他 `M月D日 HH:MM`（本地时区）。
- 相对时间：≤ 0 → `即将重置`；< 1 分钟 → `不到 1 分钟后`；< 1 小时 → `N 分钟后`；< 1 天 → `H 小时 M 分后`（M 为 0 时 `H 小时后`）；否则 `D 天 H 小时后`（H 为 0 时 `D 天后`）。

### 7.5 悬停 Markdown（error 状态）

```
**Codex Monitor：<标签>**

<处理建议>

已连续失败 N 次，建议在终端运行 `codex login`。      ← 仅 auth_expired 且 N ≥ 3

详情：<转义后的 detail>                                  ← 仅有 detail 时

点击状态栏重试
```

| ErrorKind | 标签 | 处理建议 |
| --- | --- | --- |
| not_logged_in | 未登录 | 在终端运行 `codex login`，完成后点击状态栏刷新。 |
| keyring | 凭证在钥匙串 | Codex 把凭证存在了系统钥匙串里，本扩展读不到。在 Codex 的 `config.toml` 里设置 `cli_auth_credentials_store = "file"`，再运行 `codex login`。 |
| api_key | API Key 模式 | 额度监控只支持用 ChatGPT 账号登录的 Codex（`codex login`）。API Key 按量计费，没有 5 小时 / 7 天额度。 |
| auth_expired | 凭证过期 | 用一次 Codex（VS Code 扩展或 CLI）让它自动刷新凭证，本扩展会随之自动恢复。 |
| network | 网络错误 | 无法连接 chatgpt.com。检查网络或代理设置；扩展会自动退避重试。 |
| api_error | 接口异常 | 用量接口返回了意料之外的结果，可能已经变化。运行命令 **Codex Monitor: 复制调试信息** 排查。 |

loading 状态的 tooltip：`Codex Monitor：正在获取用量…`

---

## 8. 刷新与调度（monitor.ts / scheduler.ts）

### 8.1 一次刷新

1. `readCredentials`。非 ok 时清空旧数据，按映射进入错误态：`keyring`→keyring（detail `cli_auth_credentials_store = "<store>"`），`api_key`→api_key，`not_logged_in` 和 `corrupt`→not_logged_in（detail 用原 detail）。
2. `fetchUsage`。
3. ok → `parseUsage`；SchemaError → api_error。成功则连续失败数清零，状态 ok，记录 fieldNames，`log.info` 一行摘要。
4. 失败映射：`auth`→auth_expired；`network`→network（瞬时）；`transient_http`→api_error（瞬时）；`http`、`schema`→api_error。

### 8.2 瞬时失败与旧数据

- 每次失败连续失败数 +1。
- **瞬时失败**且有上次成功数据且连续失败数 < 3 → 状态为 `ok` + `stale`（继续显示旧数据）；否则进入 error 态。
- 「上次成功数据」只在同一账号内有效：本次读到的 accountId 与旧数据记录的 accountId 都存在且不同时，立即丢弃旧数据。accountId 只保存在内存里，绝不输出。

### 8.3 计时

- 间隔 = `refreshIntervalMinutes`（夹到 1–60）× 60 000 ms。
- 下次延迟：成功或非瞬时失败 → 间隔；瞬时失败 → `min(间隔 × 2^n, max(30 分钟, 间隔))`，n = 连续失败数（上限 10）。5 分钟间隔下依次为 10、20、30、30 分钟。
- 401 / 403 不加长间隔（Codex 刷新 token 后马上能恢复）。
- 维护 `nextDueAt`；用 `setTimeout` 计时。
- `pauseWhenUnfocused` 为 true 且窗口失焦：不设计时器。重新聚焦：`nextDueAt` 未设置或已到期 → 立即刷新；否则按剩余时间计时。
- 修改刷新间隔：`nextDueAt = 上次尝试时间 + 新间隔`，重新计时。
- 倒计时开启时，另设一个每 60 秒只重新渲染、不发请求的计时器；窗口失焦且开启了暂停时停止它，回到前台时立即重渲染一次再恢复；`showResetCountdown` 改为 `off` 时停止；dispose 时清理。
- **同一时刻最多一个请求**：刷新进行中再次调用直接返回同一个 Promise。刷新结束后（finally）重新计时并渲染。

### 8.4 文件监听

`vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(codexHome), 'auth.json'))`，监听 change / create / delete，防抖 2 秒后刷新。目录设置变化时重建监听。

请求进行中收到文件事件时，记一次「待补刷」，当前请求结束后最多补刷一次；补刷开始时清除尚未触发的防抖计时器，把此前收到的事件一并消费。

### 8.5 启动

`activate` → 创建 Monitor → 注册命令和监听 → 渲染 loading → 立即刷新一次（不管窗口是否聚焦）。所有资源放进 `context.subscriptions`；dispose 时清理所有计时器和监听，并通过 AbortSignal 取消在途请求；dispose 之后不再更新状态、不再补刷。

---

## 9. 调试信息（copyDebugInfo）

复制以下 JSON（2 空格缩进）到剪贴板，然后 `showInformationMessage('Codex Monitor：调试信息已复制到剪贴板（不含 token 和账号 ID）。')`：

```json
{
  "extension": "my-codex-monitor 0.1.0",
  "vscode": "1.xx.x",
  "platform": "darwin arm64",
  "codexHome": "~/.codex",
  "credentialState": "ok",
  "lastAttempt": "ISO 时间",
  "lastReason": "定时",
  "lastHttpStatus": 200,
  "lastDurationMs": 132,
  "lastError": { "kind": "network", "message": "ETIMEDOUT" },
  "consecutiveFailures": 0,
  "responseFields": ["additional_rate_limits", "credits", "plan_type", "rate_limit", "rate_limit.allowed", "..."],
  "snapshot": { "plan": "plus", "limitReached": false, "fetchedAt": "ISO", "primary": { "usedPercent": 12, "windowSeconds": 18000, "resetAt": "ISO" }, "secondary": { "...": "..." } },
  "settings": { "refreshIntervalMinutes": 5, "displayMode": "used", "thresholds": { "warning": 80, "critical": 95 }, "pauseWhenUnfocused": true }
}
```

缺失值写 `null`。先对对象里的每个字符串值执行 `redact()`，再 `JSON.stringify`；不要对序列化后的整串做 `redact()`（会破坏 JSON 转义）。写入剪贴板前用 `JSON.parse` 自检，失败时提示错误而不是提示成功。`responseFields` 只收录匹配 `^[a-z][a-z0-9_.]{0,63}$` 的键名，其余合计为一项 `"<其他 N 个键>"`。

---

## 10. 日志与脱敏

- `vscode.window.createOutputChannel('Codex Monitor', { log: true })`。
- 记录：启动（版本、`tildify` 后的目录）、每次成功摘要（原因、状态码、耗时、各窗口百分比）、每次失败（标签、详情、连续第几次）、设置变化、阈值被交换。
- `redact(text)`：把 `Bearer <任意非空白>` 换成 `Bearer [REDACTED]`；把 `eyJ...` 形式的 JWT 换成 `[REDACTED]`；把 ≥ 40 位的 `[A-Za-z0-9_-]` 串换成 `[REDACTED]`。邮箱（本地部分和域名都不含 `/`、`@` 和空白，且域名以 2 个及以上字母的顶级域结尾）换成 `[REDACTED]`。普通中文日志，以及 `~/.codex/auth.json`、`~/work/pkg@1.2.3/auth.json`、`~/work/@scope/pkg/auth.json` 这类路径保持原样。

---

## 11. 必须有的测试

- **parse**：正常响应；primary 为 null；`limit_reached` true；`allowed` false；只有 `reset_after_seconds`；`reset_at` 为毫秒；百分比 130 → 100、−5 → 0、字符串 `"42"`；缺 `used_percent` 的窗口被忽略；四种 SchemaError；标签 18000/604800/7200/5400/缺失。
- **format**：严重度四种情况；状态栏文字（已用、剩余、单窗口、stale、两种触顶时间格式）；相对时间 7 种；绝对时间 3 种；阈值夹取与交换；6 种错误文字；auth_expired 第 1 次和第 3 次的提示差异；Markdown 转义。测试文件开头设 `process.env.TZ = 'UTC'`。
- **scheduler**：成功 / 非瞬时失败的延迟；退避序列 10/20/30/30；间隔 60 分钟时不缩短；间隔夹取；isDue。
- **倒计时**：格式 `6d20h`、`6d`、`2h13m`、`2h`、`45m`、`<1m` 及向下取整；`off` / `first` / `all` 三种模式在单窗口和双窗口下的状态栏文字；触顶时不加倒计时；resetAt 缺失或已过去时不加；60 秒重渲染计时器不发请求，失焦暂停、`off` 和 dispose 时停止。
- **auth / codexHome**：account_id 直取；从 id_token 取；非 JWT；两种 api_key；空 token；损坏 JSON；config.toml 顶层 / 表内 / 注释；临时目录下的 4 种文件情况；改写 auth.json 后再读拿到新 token；目录优先级与 `~` 展开。
- **usageClient**（本地 http 服务器）：200 及请求头断言；无账号 ID 时不发该头；401/403/429/503/404 分类；非 JSON；超大响应；超时；连接被拒；所有失败结果里不含 token；`USAGE_URL` 常量值。
- **redact**：JWT、Bearer、长串被替换；普通日志不变。
- **monitor 冒烟测试**：用 `Module._load` 拦截 `'vscode'`，注入最小假实现，`Monitor` 通过依赖注入拿到假的 `readCredentials` / `fetchUsage` / `now`。覆盖：启动显示正常文字；警告变黄、触顶变红；网络失败先 stale 再错误；401 后成功恢复；四种凭证状态映射；结构异常；切换显示模式立即重渲染；调试信息和日志里没有 token 与账号 ID；三个并发刷新只发一次请求。每个用例结束 `dispose()`，保证测试进程能退出。

---

## 12. 验收

- `npm test` 全部通过，进程在几秒内自行退出（无悬挂计时器）。
- `npm run package` 生成 `my-codex-monitor-<package.json 中的版本>.vsix`，过程中没有交互式提问；`.vsix` 里只有 `out/src/*.js`、`package.json`、`readme.md`、`LICENSE.txt`。
- `package.json` 没有 `dependencies`。
- 全仓库搜索不到真实 token 的写入、`refresh_token` 的使用、或对 `auth.json` 的写操作。

---

## 13. 修订记录

| 版本 | 来源 | 修改 |
| --- | --- | --- |
| v1.0 | 初版 | — |
| v1.1 | 任务 2b（指挥授权） | §4.4 路径用 tildify 显示；§5.1 失败前销毁请求和响应、错误处理不得抛出；§5.2 TLS 错误码与中途断开 |
| v1.2 | 任务 4b（指挥授权） | §5.1 signal 取消；§7.2 剩余显示值、触顶优先于 stale；§7.4 套餐名白名单；§8.2 旧数据限同一账号；§8.4 补刷最多一次；§8.5 dispose 取消在途请求；§9 先脱敏再序列化、键名白名单、JSON 自检；§10 邮箱规则 |
| v1.3 | 任务 5（指挥授权） | §1、§3.2 新增 `showResetCountdown`，版本 0.2.0；§5.1 signal 由调用方独占；§5.3 primary/secondary 只是位置（部分套餐只有一个 7 天窗口）；§7.2 倒计时格式；§8.3 60 秒重渲染计时器；§11 倒计时测试；§12 包名随版本 |
