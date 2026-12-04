# AGENTS.md — Agent Battery

VS Code 扩展：在状态栏用「电池」显示多个 AI 编程 Agent（本版为 Codex，后续 Claude Code、Grok、WorkBuddy）的剩余额度。
**完整规格在 `docs/SPEC.md`（v2.0），动手前必须完整读一遍。** `docs/archive/` 里的旧规格只作历史参考。

## 硬性规则（违反任意一条 = 任务失败）

1. **运行时零第三方依赖**：`dependencies` 必须不存在或为空。devDependencies 只允许：`typescript`、`@types/node`、`@types/vscode`、`@vscode/vsce`，以及生成图标用的 `polygon-clipping`、`svgicons2svgfont`、`svg2ttf`、`ttf2woff`。
2. **HTTP 只用 `node:https`**。不要用 axios、node-fetch、undici 或全局 `fetch`。
3. **每个 provider 的用量接口地址写死在该 provider 的代码里**，不得做成设置项、环境变量或命令参数（测试可以通过函数参数注入本地地址）。
4. **对所有 Agent 的凭证只读**：绝不写入任何凭证文件，绝不刷新 token，绝不使用 refresh token。
5. **不缓存 token**：每次刷新都重新读取凭证。
6. **token、账号 ID、邮箱绝不出现在**日志、错误信息、调试信息、测试快照里。所有日志先经过 `redact()`。（这里指从凭证文件或接口读到的真实值。测试里的合成假数据不受限；用户自己配置的路径一律经 `tildify()` 后显示。）
7. `@types/vscode` 的版本**不得高于** `engines.vscode`（`^1.85.0`），用 `~1.85.0`。
8. `src/core/` 下的模块是纯逻辑，**不得 import `vscode`**，用 `node:test` 测试。
9. **不要修改 `docs/SPEC.md`**。规格有歧义或缺失时，停下来在汇报里列出问题，不要自行发挥。任务卡里明确授权的修改除外。
10. 测试里**不得访问真实网络**；HTTP 测试用本地 `http.createServer` + 注入的 request 函数。
11. **provider 隔离**：`src/providers/<id>/` 只能 import `src/core/` 和 Node 内置模块，不得 import 其他 provider，也不得 import `vscode`（凭证文件监听由 `ui/` 层根据 `watchTargets()` 建立）。
12. **未选中的 Agent 不碰**：不在生效集合里的 provider，不读凭证、不发请求、不建文件监听。
13. **状态栏项永远不设置 `backgroundColor`**；颜色只能通过 `color` 使用 `agentBattery.warningForeground` / `agentBattery.criticalForeground` 两个主题颜色。

## 常用命令

```bash
npm install
npm run icons        # 生成 101 个电池图标并更新 package.json 的 contributes.icons
npm run compile
npm test
npm run package      # 校验图标 → 测试 → 打包 agent-battery-<版本>.vsix
```

## 环境

- macOS；Node.js ≥ 22；TypeScript `~5.9.3`，`strict: true`，输出到 `out/`。

## 每次任务结束的汇报格式

1. 改动的文件，每个一行说明
2. `npm test` 的 pass / fail 数量（贴最后几行输出）
3. 与 SPEC 不一致、或你做了假设的地方；对 `.gitignore`、`.git/info/exclude`、git 配置的任何改动也必须写在这里
4. 需要人来决定的问题
5. 提交：`git add -A && git commit -m "<任务卡里给的 message>"`
