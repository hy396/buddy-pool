## 致谢 / 上游项目（重要）

BuddyPool **不是从零实现号池**：号池本体、Web 管理面板与 Go 后端均来自开源项目
**[linguo2625469/workbuddy2api-panel](https://github.com/linguo2625469/workbuddy2api-panel)**（MIT），
它本身是已删除的 **[Sliverkiss/workbuddy2api](https://github.com/Sliverkiss/workbuddy2api)** 的增强分支。
本项目将它的源码与 Windows 预编译后端放在 `backend/`，并把它的 Web 面板镜像到 `src/panel/wb/`，
在其上增加了：原生桌面壳（托盘 / X 最小化）、Node 网关代理、官方 CC Switch 导入链接、统一启动器。

原始 MIT 许可声明见 [`backend/LICENSE`](backend/LICENSE)，归属说明见 [`NOTICE`](NOTICE)。
BuddyPool 与上游作者无隶属或背书关系；请同时遵守上游 README 的使用声明与免责条款
（仅限本人授权账号、本机 / 私有环境使用，禁止批量小号与转售）。

# BuddyPool（wb2claude）

这个仓库现在的主角色是 **WorkBuddy2API 号池控制台**：管理 WorkBuddy 号池、查看用量 / 积分构成 / 模型档位，并给 **官方 CC Switch** 生成 `ccswitch://` 导入链接。

> **UI 现为 WorkBuddy2API 原版面板外观**（左侧导航：账号池 / 用量 / 积分构成 / 任务中心 / 模型与档位 / 配置 / 运行日志），
> 只在最下面多一个 **导入 CC Switch** 页。原本自己画的页面（含旧日志页）已全部撤掉；原版日志页功能更全
> （请求记录筛选、IP / UA、请求 ID、日志频道、自动滚动），因此保留原版。
> **不再维护修改版 cc-switch**（之前 `cc-switch/` 里的 fork 已归档、不再启动、不再写入文档主流程）。
> 客户端供应商由用户自己下载的官方 CC Switch 管理；本工具只做号池侧。

> **官方 CC Switch 已安装（v4.0.56）**：`ccswitch://` 协议由
> `%LOCALAPPDATA%\Programs\CC Switch\cc-switch.exe` 接管（已实测在归档目录不存在时仍可打开导入链接）。
> 因此 `D:\Test\WorkbuddytoCluade\cc-switch` 归档目录可以安全删除。

```
Official CC Switch（Claude Code / Codex）── 本地路由 ──▶ WorkBuddy2API :7863 ──▶ WorkBuddy 号池
                                                             ▲
BuddyPool :8787（号池 / 用量 / 积分构成 / 模型 / 日志 / 设置 / 导入 CC Switch）
```

## 0. 开源 / 换机器准备

本项目**不含号池数据**：账号凭证与号池状态属于 WorkBuddy2API，在本机
`C:\Users\<你>\Documents\deepseek-harness\default-workspace\workbuddy2api-panel\` 的
`auths\`（凭证）和 `data\`（`state.json` 签到/冷却/积分、`usage.json` 用量、`request-logs\`）。
开源时**不要提交**这些，也不要提交本项目的 `config.json`（含真实 API Key）——只提交
`config.example.json`（`.gitignore` 已忽略 `config.json`、`data\`、`tools\wbclient-shell.exe` 与 `tools\*.dll`）。

别人 clone 后要准备：

1. 复制 `config.example.json` 为 `config.json`，填入自己的 `api_key` 与 `upstream.api_key`（WorkBuddy2API 的 key）。
2. 先装好 WorkBuddy2API（监听 `:7863`）——号池本身由它管理，本项目只是它的控制台镜像 + 网关。
3. 生成原生壳：下载 NuGet 包 `Microsoft.Web.WebView2`，把 `Microsoft.Web.WebView2.Core.dll` 和
   `Microsoft.Web.WebView2.WinForms.dll` 放到 `tools\wv2\`（或直接放 `tools\`），然后双击
   `tools\build-shell.cmd` 生成 `tools\wbclient-shell.exe`（需要系统自带 .NET Framework 的 csc.exe）。
4. 双击 `start.cmd` 即可；`ccswitch://` 导入需要用户自己安装官方 CC Switch v4.0.10+。

## 1. 快速开始

前提：WorkBuddy2API 正在本机 `http://127.0.0.1:7863` 运行（`curl http://127.0.0.1:7863/healthz`）。

```powershell
cd D:\Test\WorkbuddytoCluade
.\start.cmd               # 唯一入口：后台起服务 + 打开号池控制台（无黑框终端）
```

- `start.cmd` 启动**原生桌面壳** `tools/wbclient-shell.exe`（WinForms + WebView2），加载 `http://127.0.0.1:8787/wbpanel/?key=上游key`。是真 exe，有标准最小化 / 关闭按钮。
- **单应用、无黑框终端**：`start.cmd` 用隐藏方式启动后台启动器，桌面上只出现号池控制台一个窗口；服务日志写入 `data/wb2claude-client.log`。生命周期仍绑定：托盘「退出应用」关闭控制台后，启动器自动停掉服务；点 X 只是收进托盘，应用继续运行。
- **点窗口右上角 X（或 Alt+F4）会最小化到系统托盘**，不会退出；双击托盘图标恢复，托盘菜单「退出应用」才真正退出。
- 重复执行 `start.cmd` 只会把已有窗口切到前台，不会开第二个窗口。
- `config.json` 的 `api_key` 是控制台自己的入站 key；`upstream.api_key` 是 WorkBuddy2API 的 key（用于号池管理 + 导入链接）。

## 2. 号池控制台页面

整个客户端就是 **WorkBuddy2API 原版面板**（`src/panel/wb/` 静态镜像 + `/wbapi/` 原样代理），
显示与 `http://127.0.0.1:7863/panel/` 完全一致。左侧导航：

| 页签 | 说明 |
|---|---|
| **账号池** | 原版账号池：签到状态（已签显示「已签」）、积分、冷却、批量操作、模型锁池、到期提醒 |
| **用量** | 原版用量页：KPI 卡、token 时序图、按账号/模型/域明细、积分扣除历史、时间范围 |
| **积分构成** | 原版积分页：到期分布、账号对比、逐包明细折叠 |
| **任务中心** | 原版任务中心 |
| **模型与档位** | 原版模型目录（只读） |
| **配置** | 原版 WorkBuddy2API 配置（提示词模式、定时任务等） |
| **运行日志** | 原版日志页：请求记录（筛选/IP/UA/请求 ID）+ 运行日志频道 |
| **导入 CC Switch** | 本项目新增，见下一节 |

截图在 `%TEMP%\wb2claude-ui-*.png`。

## 3. 导入官方 CC Switch（核心）

点击左栏「导入 CC Switch」，页面基于 WorkBuddy2API 的地址 / api_key / 模型目录，**实时生成官方 CC Switch 支持的 `ccswitch://v1/import?...` 深链**（不读不写 cc-switch 的数据库）。

| 目标 App | endpoint | apiFormat | 模型 |
|---|---|---|---|
| Claude Code | `http://127.0.0.1:7863` | `openai_chat` | `model` + `sonnetModel` / `opusModel` / `haikuModel` / `fableModel`（页面可下拉选，默认沿用旧的 `config.models` 别名映射） |
| Codex | `http://127.0.0.1:7863` | `openai_chat` | `model` 一个默认模型 + `config`(`configFormat=toml`) 写入 `model_reasoning_effort` 思考强度 + `model_catalog_url` 指向同源 `/v1/models`（导入后 Codex `/model` 菜单可列出全部模型） |
| WorkBuddy | `http://127.0.0.1:7863/v1/chat/completions` | `openai_chat` | 只带一个模型；其余模型到 CC Switch 的 WorkBuddy 页补 |

按钮：「打开 CC Switch 导入」= 真正的 `ccswitch://` 链接；「复制链接」= 备用。官方 CC Switch **v4.0.10+** 收到后弹确认框，确认即可导入。

**思考强度**：页面顶部「思考强度」下拉（low / medium / high / xhigh / max）只对 Codex 生效——生成链接时把所选值写进 `config.toml` 的 `model_reasoning_effort`。Claude Code 的思考强度由 CC Switch 本地路由层按模型档位处理，不通过这个下拉。

**Codex 模型数量**：官方 deep link 协议只接受一个 `model` 参数，所以卡片里只显示一个默认模型。但链接附带同源 `model_catalog_url`，导入后 Codex 的 `/model` 菜单会列出 WorkBuddy2API 的全部模型（页面顶部已说明）。

导入后（页面里也会写全）：

1. 官方 CC Switch → **设置 → 路由** → 打开「路由总开关」；
2. 打开 **Claude Code** / **Codex** 的「路由启用」；
3. 回 Claude Code / Codex 页启用「WorkBuddy 号池」供应商（卡片会显示「需要路由」）；
4. 重启 Claude Code / Codex 的终端窗口（它们只在启动时读配置）。

WorkBuddy 的深链不需要路由（CC Switch 直接写它的 models.json）；Claude Code / Codex 用 `apiFormat=openai_chat` 必须走 CC Switch 本地路由，由路由把 Responses / Messages 转成 `/v1/chat/completions` 发给 7863。

如果 `ccswitch://` 没有反应：确认已安装官方 CC Switch（`github.com/farion1231/cc-switch/releases`），或复制链接到浏览器地址栏。

## 4. 今日已签到状态

- 数据源：`/panel/api/overview` 的 `accounts[].checkin_done`（WorkBuddy2API 的 `last_checkin_day` 已持久化到 `state.json`，重启不丢）。
- 控制台在账号状态旁显示「今日已签到」；已签到的账号按钮变成 disabled 的「已签到」。
- 单号签到后按返回的 `checkin_done` / 重新拉 overview 更新；批量签到后延迟再拉一次。重启客户端后仍从 overview 读回。
- 之前“重启就变回没签到”的根因是旧管理客户端从未渲染 `checkin_done`，不是后端状态丢失。

## 5. 最小化到系统托盘

- 最小化逻辑写在原生壳 `tools/wbclient-shell.cs`（编译为 exe）；`POST /panel/api/window/minimize` 仍保留供程序化调用。
- 原生壳自带系统托盘图标（显示 / 最小化到系统托盘 / 退出应用）和单实例 Mutex；`scripts/client.mjs` 只负责起服务和壳。
- 非 Windows 或没有 PowerShell 时降级：使用系统标题栏的普通最小化。

## 6. 管理 API（除 bootstrap / 静态页外都要 `x-api-key` 或 `Authorization: Bearer`）

| 端点 | 说明 |
|---|---|
| `GET /panel/`、`/panel/app.js`、`/panel/style.css` | 静态单页客户端 |
| `GET /panel/api/bootstrap` | 是否需要鉴权等公开信息 |
| `GET/POST /panel/api/gateway/config` | 读 / 写 wb2claude 的 config.json |
| `GET /panel/api/pool/overview` | 透传 WorkBuddy2API `/panel/api/overview` |
| `GET /panel/api/pool/models`、`GET/POST /panel/api/pool/config` | 模型目录 / 提示词模式配置 |
| `GET /panel/api/pool/usage?hours=24` | 透传 `/panel/api/usage`（hours: 0–1440，0=全部） |
| `GET /panel/api/pool/packages` | 透传 `/panel/api/packages`（积分构成） |
| `GET /panel/api/pool/model_probes` | 透传 `/panel/api/model_probes` |
| `GET /panel/api/ccswitch/links` | 生成 3 条官方 `ccswitch://` 导入链接；可用 `defaultModel/sonnet/opus/haiku/codex/workbuddy` 覆盖默认模型 |
| `POST /panel/api/window/minimize` | 把当前号池控制台窗口最小化到系统托盘 |
| `POST /panel/api/pool/accounts/{uid}/{checkin,balance,revive,disable,pause,resume,remove}` | 单号操作 |
| `POST /panel/api/pool/batch/{checkin_all,balance_all,travel_all,activity_all,keepalive_all}` | 批量操作 |
| `POST /panel/api/pool/login/start`、`GET /panel/api/pool/login/poll?state=` | 添加账号（OAuth 设备授权） |

## 7. 配置（config.json）

```jsonc
{
  "listen": "127.0.0.1:8787",          // 控制台 + 旧网关地址
  "api_key": "sk-wb2claude-local-…",   // 控制台入站 key
  "upstream": {
    "base_url": "http://127.0.0.1:7863",
    "api_key": "sk-…"                  // WorkBuddy2API api_key
  },
  "models": [ /* 旧 Claude 别名映射；仅旧网关 + 导入默认值使用 */ ],
  "model_prefixes": [ /* 同上 */ ],
  "default_upstream_model": "cn:deepseek-v4.1-flash",
  "default_effort": "high",
  "max_body_bytes": 33554432,
  "log_requests": false
}
```

旧 `wb2claude` 的 Anthropic Messages 网关（`/v1/messages`、`/v1/models`）与 Claude 别名映射代码 **保留兼容但不推荐**：旧 Claude Code settings 片段已从 UI 删除，用官方 CC Switch 的 `openai_chat` 路由更直接。

## 8. 运行与测试

```powershell
# 单元测试
node --test "test/*.test.mjs"

# 无头 Edge 驱动整个号池控制台的所有页签（需要 Edge/Chrome）
node scripts\ui-check.mjs http://127.0.0.1:8787 <api_key>

# 旧网关 smoke（消耗少量积分）
node scripts\smoke.mjs
```

## 9. 目录

| 路径 | 说明 |
|---|---|
| `start.cmd` | 唯一入口：启动 wb2claude + 原生壳 `tools/wbclient-shell.exe`（带托盘、X 最小化） |
| `src/admin.mjs` | 控制台静态页 + 管理 API + 白名单代理 WorkBuddy2API |
| `src/ccswitch-links.mjs` | `ccswitch://` 深链生成（纯函数，单测） |
| `tools/wbclient-shell.cs` / `wbclient-shell.exe` / `build-shell.cmd` | 原生桌面壳（WebView2 + 托盘 + X 最小化）；DLL 在 `tools/` |
| `src/window-control.mjs`、`scripts/wbclient-window.ps1`、`scripts/wbclient-tray.ps1` | 旧方案（Edge `--app` + PS 托盘），已不用 |
| `src/panel/` | 无构建的单页前端（7 个页签） |
| `src/server.mjs` / `src/translate.mjs` | 旧 Anthropic 网关（兼容保留） |
| `cc-switch/` | 旧改造 fork（**归档，不再使用**） |

## 10. 常见问题

- **点导入没有反应**：确认官方 CC Switch 已安装（注册 `ccswitch://`）；或先「复制链接」到浏览器地址栏。
- **CC Switch 卡片显示「需要路由」**：到 CC Switch 的 设置 → 路由 → 打开总开关 + 对应 App 的路由。
- **积分构成转很久**：`/panel/api/packages` 是逐账号实时查上游（并发 3），慢是正常；失败只会显示在对应账号的 error。
- **用量是空的**：WorkBuddy2API 的用量记录还在累计期，或窗口内没有请求；换「全部历史」看。
- **关闭号池控制台窗口后就没了**：保持 wb2claude 服务运行；托盘「退出托盘图标」只退出托盘，不关窗口。
