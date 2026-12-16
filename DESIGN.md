# BuddyPool（wb2claude）— 设计

## 目标

以 WorkBuddy2API（`http://127.0.0.1:7863`）为唯一号池，提供本机号池控制台（`/panel/`）：号池、用量、
积分构成、模型与档位、日志、设置，并生成官方 CC Switch 的 `ccswitch://` 导入链接。官方 CC Switch
负责 Claude Code / Codex 的供应商切换与本地路由；不再维护修改版 cc-switch。

原来的 wb2claude Anthropic Messages 协议网关（`/v1/messages`、`/v1/models`）仍保留兼容，
但不再是主使用路径；文档与界面不再以它为中心。

```
Claude Code ── Anthropic Messages (/v1/messages, SSE) ──▶ wb2claude ── OpenAI chat.completions ──▶ WorkBuddy2API ──▶ 号池
             ◀──────── message_start / content_block_* / message_delta ────────◀── chat.completion(.chunk) ──
```

## 模块边界（唯一归属）

| 模块 | 职责 | 不负责 |
|---|---|---|
| `src/config.mjs` | 读 JSON 配置 + 环境变量覆盖 + 默认值 | 业务翻译 |
| `src/models.mjs` | Claude 别名 → WorkBuddy 模型 id 的映射注册表 | 请求/响应结构 |
| `src/translate.mjs` | 纯函数：Anthropic 请求 ↔ OpenAI 请求、OpenAI 响应 → Anthropic 响应、usage 映射、token 估算 | 网络、状态 |
| `src/sse.mjs` | SSE 文本解析 / 输出格式化 | 事件语义 |
| `src/anthropic-stream.mjs` | 把 OpenAI `chat.completion.chunk` 序列变成 Anthropic SSE 事件序列（唯一状态机） | HTTP |
| `src/server.mjs` | HTTP 路由、读体、调上游、串起上面各层；把 `/panel*` 交给 admin | 翻译细节 |
| `src/auth.mjs` | 入站 Bearer / x-api-key 鉴权（server 与 admin 共用） | — |
| `src/admin.mjs` | 管理客户端后端：`/panel` 静态页 + 网关配置读写（热更新） + WorkBuddy2API `/panel/api/*` 白名单代理 | 号池状态（归 WorkBuddy2API） |
| `src/panel/wb/*` | WorkBuddy2API 原版面板静态镜像（index.html + app.js，仅把 `/panel/api/` 改为 `/wbapi/`） | 不重画 UI |
| `src/ccswitch-links.mjs` | 生成官方 CC Switch `ccswitch://v1/import` 深链（纯函数） | 读写 CC Switch 数据 |
| `tools/wbclient-shell.cs` → `wbclient-shell.exe` | 原生桌面壳：WinForms + WebView2 + NotifyIcon；X/Alt+F4 → 隐藏到托盘；单实例 Mutex | — |
| `tools/wv2/*.dll`、`tools/build-shell.cmd` | WebView2 托管运行库（NuGet）+ 编译脚本 | — |
| `src/window-control.mjs`、`scripts/wbclient-window.ps1`、`scripts/wbclient-tray.ps1` | 旧 Edge `--app` + PS 托盘方案（已废弃） | — |
| `src/panel/*` | 我们自己的旧管理 SPA（**不再作为客户端入口**，仅保留兼容） | — |
| `src/panel/wb/*` | WorkBuddy2API 原版面板的完整静态镜像，作为客户端入口；新增「导入 CC Switch」页 | — |
| `src/cli.mjs` | 加载配置、启动/停止 server | — |
| `scripts/client.mjs` | 客户端启动器：后台起服务 + 启动原生壳 exe（URL 用上游 key） | — |

## 关键签名

```js
// config.mjs
loadConfig(configPath: string): Config
// Config = { listen, api_key, upstream:{base_url,api_key,timeout_ms},
//            models: ModelEntry[], model_prefixes: {prefix,upstream_model}[],
//            default_upstream_model, default_effort, max_body_bytes, log_requests }
// ModelEntry = { id, upstream_model, display_name?, description? }

// models.mjs
createModelRegistry(config): {
  resolve(requested: string): { requested, upstreamModel, matched: 'alias'|'prefix'|'passthrough'|'default' },
  list(): AnthropicModel[],                 // {type:'model', id, display_name, description, created_at}
}

// translate.mjs
toOpenAIRequest(body: AnthropicRequest, ctx: {upstreamModel: string, stream: boolean, sessionId?: string, defaultEffort?: string}): OpenAIChatRequest
toAnthropicMessage(chat: OpenAIChatResponse, ctx: {requestedModel: string, messageId?: string}): AnthropicMessage
estimateInputTokens(body: AnthropicRequest): number
mapUsage(openaiUsage: object): { input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens }
GatewayError { status, type, message }

// sse.mjs
readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<{ data?: string, comment?: string }>
formatSSE(event: string, data: object): string

// anthropic-stream.mjs
new AnthropicStreamEncoder(writeEvent: (event: string, data: object) => void, ctx: {
  model: string, messageId: string, inputTokens: number
})
  start() / push(openaiChunk: object) / ping() / finish() / error(type, message)

// server.mjs
createGatewayServer(config): http.Server

// admin.mjs
createAdminService({ config, configPath, onConfigChanged(next) }): { handle(req, res, url) }
//   GET  /panel/                          → SPA（index.html / app.js / style.css）
//   GET  /panel/api/bootstrap             → { auth_required, listen, upstream }（公开）
//   GET/POST /panel/api/gateway/config    → 读/写 wb2claude config.json，保存后调用
//                                             onConfigChanged → 重建 model registry
//   /panel/api/pool/*                     → 用 upstream.api_key 代理 WorkBuddy2API panel API
//   GET  /panel/api/pool/usage?hours=24   → 透传 /panel/api/usage
//   GET  /panel/api/pool/packages         → 透传 /panel/api/packages
//   GET  /panel/api/pool/model_probes     → 透传 /panel/api/model_probes
//   GET  /panel/api/ccswitch/links        → buildCcSwitchLinks(...) 3 条 ccswitch:// 深链
//   POST /panel/api/window/minimize       → 隐藏号池窗口到系统托盘
```

## 转换规则

- 顶层 `system`（string 或 text block 数组）→ 若干条 OpenAI `system` 消息，逐块保留。
- `messages[].content` 的 text / image / tool_use / tool_result / thinking 分派：
  - text → `content`（纯文本时合并为 string）
  - image（base64/url）→ `image_url`（data URL 或原 URL）
  - assistant `tool_use` → `tool_calls[].function`，arguments 为 `JSON.stringify(input)`
  - user `tool_result` → 独立的 `{role:'tool', tool_call_id, content}`（文本拼平）
  - assistant `thinking` → `reasoning_content`
  - `role:'system'` 的消息 → OpenAI system 消息（Claude Code 的 mid-conversation system）
- Anthropic `tools[]` → OpenAI `tools[]`（function 形态）；`tool_choice`
  `auto|any|tool|none` → `auto|required|{function}|none`。
- `thinking` / `output_config.effort` → `reasoning_effort`（deepseek 模型另带
  `thinking.type`，可真正关闭）；缺省 `high`。
- `x-claude-code-session-id` → 顶层 `conversation_id`，让 WorkBuddy2API 的会话粘性生效。
- 响应 `finish_reason` → `stop_reason`：stop→end_turn、length→max_tokens、
  tool_calls→tool_use、content_filter→refusal。
- 流式：一张 OpenAI chunk 流只经过 `AnthropicStreamEncoder` 一个状态机；
  事件序列固定为 message_start → (content_block_start → *delta → content_block_stop)* →
  message_delta → message_stop。上游 `: heartbeat` 注释 → `ping`。
- 上游错误 → Anthropic 错误信封 `{type:'error', error:{type, message}}`，HTTP 状态原样保留。

## 管理客户端

- 客户端入口是 `/wbpanel/`（WorkBuddy2API 原版面板镜像），左侧导航与官方面板一致；最下面新增
  「导入 CC Switch」。数据全部经 `/wbapi/*` 原样代理到 WorkBuddy2API `/panel/api/*`，不复制状态机。
  自己的旧 `/panel/` SPA 保留但不再是入口。
- 旧 `模型` 页里的 Claude 别名映射 / 前缀兜底 / 默认 effort 编辑界面已删除；`模型` 页现在是
  原版面板的镜像（`/wbpanel/#models`），与 `http://127.0.0.1:7863/panel/#models` 完全一致。
- **用量 / 积分构成 / 模型**三个页签直接镜像原版面板：`src/panel/wb/` 存原版静态文件（仅把 API 前缀
  改为 `/wbapi/`），`/wbapi/*` 由 admin 原样代理到 `7863/panel/api/*`（**不套 `{ok,data}` 外壳**，
  因为原版 `api()` 直接读上游响应体）；iframe URL 用 `?key=<上游api_key>#<view>` 分别传 key 和视图，
  原版面板自己根据 hash 切换视图。这样 UI 零维护、显示 100% 一致。
- 客户端是真正的原生 exe（`tools/wbclient-shell.exe`），有标准最小化 / 关闭按钮；
  `FormClosing` 事件里除了托盘菜单「退出应用」外一律 `Cancel + Hide()`，所以点 X / Alt+F4 = 最小化到托盘，
  双击托盘图标或菜单「显示」恢复。单实例用 `Mutex(Local\Wb2cAppShell)`。
- 签到：直接读 `/panel/api/overview` 的 `accounts[].checkin_done`（WorkBuddy2API 已持久化
  `last_checkin_day`）；已签到显示「今日已签到」并禁用签到按钮，重启后仍从 overview 读回。
- `导入 CC Switch` 页由 `src/ccswitch-links.mjs` 生成官方深链：Claude Code / Codex 用
  `apiFormat=openai_chat` + endpoint `http://127.0.0.1:7863` + `model/sonnetModel/opusModel/haikuModel`；
  WorkBuddy 用 endpoint `http://127.0.0.1:7863/v1/chat/completions` + 单 model。UI 提供下拉映射、
  「打开 CC Switch 导入」/「复制链接」以及开启 CC Switch 本地路由的步骤。
- 程序化隐藏接口 `POST /panel/api/window/minimize` 保留；实际 X→托盘由原生壳的 `FormClosing` 处理。
- 网关配置保存：读 `config.json` 原始对象 → 只改白名单字段 → `normalizeConfig` 校验 →
  临时文件 + rename 原子落盘 → 用新配置覆盖内存 `config` 并重建 `createModelRegistry`。
  这样 `models` / `model_prefixes` / 默认值、`upstream.*` 等热生效；`listen` 标注需重启。
- 鉴权：`/panel/api/bootstrap` 与静态页公开，其余走 `isAuthorized`（与 `/v1/*` 同一套 key）。
  `start.cmd` 把 api_key 放在 URL 的 fragment（`#key=...`），浏览器不会把它发给服务器。
- 启动器 `scripts/client.mjs`：healthz 探活 → 没起就 detached 启动 `src/cli.mjs`（日志
  `data/wb2claude-client.log`）→ 等就绪 → 启动 `tools/wbclient-shell.exe --url .../wbpanel/?key=上游key`。

## 不做

- 重写 / fork WorkBuddy2API（它继续负责号池、冷却、重试、定时任务）。
- Anthropic 服务端工具（web_search 等）、prompt caching、files/batches API。
- 在网关里重试上游请求（WorkBuddy2API 已按账号轮转，重试会重复计费）。

## CC Switch 集成（cc-switch/）

- **已废弃**：`cc-switch/` 下之前 fork 的 `workbuddy-switch` 分支（commit `3c2c80e`）仅作归档，
  不参与 `start.cmd`、文档主流程和验证；不要构建它。
- 官方 CC Switch（用户自己下载，v4.0.10+）支持 `ccswitch://v1/import?resource=provider&app=...` 深链；
  本项目只生成链接，不读写官方 CC Switch 数据库。官方收到链接会弹确认框导入。
- 深链参数：`app`=`claude|codex|workbuddy`、`name=WorkBuddy 号池`、`endpoint`、`apiKey`（WorkBuddy2API
  的 api_key）、`apiFormat=openai_chat`、`model` 以及 Claude Code 的 `sonnetModel/opusModel/haikuModel/fableModel`。
  用 `URLSearchParams` 编码；链接只在当前本机页面显示，不写日志。
- 导入后需要官方 CC Switch 的「设置 → 路由 → 路由总开关 + 对应 App 路由启用」；Claude Code / Codex 的
  `openai_chat` 卡片会显示「需要路由」。WorkBuddy 深链只带一个模型。
