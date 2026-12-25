# Claude 用量状态栏

一个 [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus) 的 **Claude Desktop 页面扩展**：在 Claude Desktop 聊天输入框上方显示空闲/生成中状态胶囊，下方显示输出速度、Token 用量与缓存命中、总耗时/轮数、上下文占用。

> 数据全部读取本机文件（Codex++ 请求日志与 Claude Code 会话记录），不联网、不上传任何内容。

![预览](assets/preview.png)

## 功能

### 输入框上方状态胶囊
- 空闲：`● 空闲`
- 生成中：`● 正在生成 <模型名> · Ns`（绿点、每秒读秒）
- 点击胶囊展开「模型状态」：生成中/空闲、供应商名称、模型名称、接入端点、分组倍率、当前余额

### 输入框下方状态栏
- `◔ X tok/s`：本轮输出吞吐
- `▤ XXX tok · 缓存命中 X%`：当前统计范围的 Token 用量与缓存命中
- `◷ 总耗时 X分X秒`：本对话累计耗时
- `◯ X% · 1M/262K/...`：上下文占用与模型窗口（窗口按模型自动识别）

### 可点击浮层
| 点击项 | 浮层 | 可切换范围 | 内容 |
| --- | --- | --- | --- |
| 速度 | 会话统计 | 实时 / 本轮对话 | 请求耗时、首字延迟、模型调用速度、本次输出 / 本轮耗时、平均首字延迟、模型调用速度、本轮输出吞吐 |
| 用量与缓存 | 本轮对话 | 最近请求 / 本轮对话 / 整个会话 | 缓存命中、未缓存输入、缓存读取、输出 |
| 总耗时 | 本对话总耗时 | — | 当前耗时、已计时轮次 |
| 上下文 | 上下文占用 | — | 已用、窗口、剩余 |
| 状态胶囊 | 模型状态 | — | 生成中（读秒）/ 空闲、供应商名称、模型名称、接入端点、分组倍率、当前余额 |

- 上下文窗口自动识别：优先取 Codex++ 请求日志里该次请求记录的窗口，其次查 Codex++ 网关的 `modelWindows` 模型表，不再需要手动填写固定 1M。
- 新会话在第一条回复完成前也会显示占位状态栏与状态胶囊，生成中立刻读秒，第一条请求完成后自动替换成真实数据。
- 切换会话时状态栏/浮层自动更新；没有请求日志的旧会话回退读取 Claude Code 会话记录（transcript）。

![生成中](assets/screenshots/generating.png)
![会话统计](assets/screenshots/speed.png)
![用量与缓存](assets/screenshots/cache.png)
![上下文占用](assets/screenshots/context.png)
![模型状态](assets/screenshots/model-status.png)

## 安装

1. 安装并启动 **Codex++ 2.9.20 及以上**（需开启 Claude Desktop 本地模式/完整功能模式）。
2. 打开 Codex++ → **万物皆拓展** → **扩展市场**，搜索「**Claude 用量状态栏**」，点安装并启用。
   - 也可以手动安装：把本仓库文件放进 `%APPDATA%\Codex++\user_scripts\claude-usage-statusbar\`，并在 `user_scripts.json` 的 `claude_scripts` 中启用 `user:claude-usage-statusbar`。
3. 在 Codex++「Desktop 增强」里点 **启动 Claude**（已打开 Claude 时先「停止本地服务」再重新启动），扩展即生效。
4. 可选设置：Codex++ 扩展设置里可开关「显示模型名」（控制生成中胶囊是否带模型名称）。

## 数据来源与口径

- 请求日志：`%USERPROFILE%\.codex-session-delete\request-log.jsonl` 中 `agent` 为 `claude-desktop-local` 的请求（输出速度、首字延迟、Token、缓存、耗时）。
- 会话记录：`%USERPROFILE%\.claude\projects\*\...jsonl`（Claude Code transcript，旧会话或请求日志缺失时回退统计）。
- 上下文窗口：请求日志 `route.contextWindow` → Codex++ 网关 `gateway.json` 的 `providers[].modelWindows` → 兜底 1,000,000。
- 缓存命中 = 缓存读取 tokens ÷ 总输入 tokens；未缓存输入 = 总输入 − 缓存读取。

## 兼容性

- Claude Desktop 商店版 20.3155.1.0（新版 `epitaxy` 界面）测试通过。
- 需要 Codex++ 本地服务运行；纯页面扩展，无需额外原生依赖。

## License

[MIT](LICENSE)
