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
> **不再维护修改版 cc-switch**（早期的 fork 已移除）。客户端供应商由用户自己下载的官方 CC Switch 管理；本工具只做号池侧。

> **「导入 CC Switch」功能**需要本机已安装官方 CC Switch（v4.0.10+，`github.com/farion1231/cc-switch/releases`）来接管 `ccswitch://` 协议；不装也不影响启动与号池管理。

```
Official CC Switch（Claude Code / Codex）── 本地路由 ──▶ WorkBuddy2API :7863 ──▶ WorkBuddy 号池
                                                             ▲
BuddyPool :8787（号池 / 用量 / 积分构成 / 模型 / 日志 / 设置 / 导入 CC Switch）
```

## 0. 环境要求与开箱即用

**结论：clone 下来双击 `start.cmd` 即可用，不需要 `npm install`、不需要安装 Go、不需要手动改配置、不需要手动编译。**
前提只是下面这张环境清单（Windows 10/11 正常开发机基本都满足）：

| 依赖 | 要求 | 说明 |
|---|---|---|
| 操作系统 | Windows 10 / 11 x64 | 原生桌面壳是 WinForms + WebView2，`start.cmd` 是 cmd 脚本；不支持 macOS / Linux |
| Node.js | **v20 或更高**（没装也行，见右） | 启动器与网关的唯一运行时。无第三方 npm 依赖（只用 Node 内置模块），**无需 `npm install`**。本机找不到 Node 20+ 时，`start.cmd` 会自动下载官方 LTS 便携版到 `tools\runtime\node\`（约 30MB，国内镜像优先、SHA256 校验；免管理员、不改系统 PATH、删目录即卸载）；下载失败才弹窗提示手动安装 |
| Go | **不需要** | Go 号池后端已预编译为 `backend/wb2api.exe`（Windows）随仓库提供；只有想改后端源码的人才需要 Go |
| WebView2 Runtime | Win11 自带；Win10 装了新版 Edge 一般也有 | 原生壳渲染页面用。缺失时窗口会弹「WebView2 初始化失败」，装 Microsoft Edge WebView2 Runtime（Evergreen）即可 |
| .NET Framework 4.x | Win10 / 11 系统自带 | 首次启动用它自带的 `csc.exe` 自动编译原生壳 `tools\wbclient-shell.exe`（约几秒，之后秒开）。编译失败会自动降级到 PowerShell 壳 `scripts\wbclient-shell.ps1`，不阻塞使用 |
| PowerShell 5.1 | 系统自带 | 隐藏启动器与错误弹窗使用 |
| 端口 | `7863`、`8787` 本机空闲 | 7863 = Go 号池后端，8787 = Node 网关 + 控制台 |
| 官方 CC Switch | v4.0.10+（可选） | 仅「导入 CC Switch」功能需要，不装不影响启动 |

### 首次启动会自动完成的事

1. 本机没有 Node.js 20+ 时，自动下载官方 LTS 便携版到 `tools\runtime\node\`（弹 6 秒提示，约 30MB；`start.cmd` 后续启动会优先使用它）。本机已装 Node 20+ 则直接使用，不会下载。
2. 没有 `config.json` / `backend\config.json` 时，自动从 `*.example.json` 复制生成（默认 key 仅本机使用，自动对齐，可直接跑）。
3. 没有 `tools\wbclient-shell.exe` 时，自动调用 `tools\build-shell.cmd` 编译（WebView2 托管 DLL 已在 `tools\wv2\` 里入库）。
4. 拉起 Go 号池后端（`:7863`）→ Node 网关（`:8787`）→ 打开 BuddyPool 桌面窗口（`http://127.0.0.1:8787/wbpanel/`）。

### 首次使用唯一需要手动做的一步：添加账号

仓库**不含号池账号数据**。账号凭证在 `backend\auths\`，号池状态（签到 / 冷却 / 积分）、用量、请求日志在 `backend\data\`
（都被 `.gitignore` 忽略，不会提交）。`auths\` 为空时窗口照常打开，只是号池里 0 个账号、`/healthz` 返回 503 属于正常现象；
在窗口里 **账号池 → 添加账号** 走一次 WorkBuddy 设备授权（OAuth）登录即可，之后即可正常签到、看用量、导入 CC Switch。

> 开源 / 分享时不要提交 `config.json`（含真实 key）、`backend\config.json`、`backend\auths\`、`backend\data\` 与 `data\`。

## 1. 快速开始

**前提：满足第 0 节的环境清单即可，无需提前启动任何服务**——`start.cmd` 会自动拉起 Go 号池后端（`:7863`）与 Node 网关（`:8787`）；已有实例在跑则直接复用。

```powershell
cd <项目目录>
.\start.cmd               # 唯一入口：后台起服务 + 打开号池控制台（无黑框终端）
```

- 首次启动会自动创建配置、自动编译原生壳（几秒），之后每次启动都是秒开。
- `start.cmd` 启动**原生桌面壳** `tools/wbclient-shell.exe`（WinForms + WebView2），加载 `http://127.0.0.1:8787/wbpanel/?key=上游key`。是真 exe，有标准最小化 / 关闭按钮。
- **单应用、无黑框终端**：`start.cmd` 用隐藏方式启动后台启动器，桌面上只出现号池控制台一个窗口；服务日志写入 `data/wb2claude-client.log`，启动器日志写入 `data/launcher.log`。生命周期：托盘「退出应用」关闭控制台后，启动器自动停掉它拉起的服务；点 X 只是收进托盘，应用继续运行。服务以独立进程方式启动（不随启动器退出而消失），启动器意外退出时已打开的面板仍可继续使用。
- **自动恢复（自愈）**：窗口内置监督定时器，每 5 秒探测 `:8787` 与 `:7863` 的 `/healthz`；连续 2 次探测失败（例如内存不足导致网关/后端被系统结束）会自动调用 `node scripts/client.mjs --repair` 把挂掉的服务重新拉起（失败按 10/20/40/60 秒退避重试），服务恢复后自动刷新页面；WebView2 渲染进程崩溃也会自动重载。无需关闭窗口或重启 `start.cmd`。
- **点窗口右上角 X（或 Alt+F4）会最小化到系统托盘**，不会退出；双击托盘图标恢复，托盘菜单「退出应用」才真正退出。
- 重复执行 `start.cmd` 不会开第二个窗口：单实例机制会把已有窗口（即使藏在托盘里）切到前台；若此时有服务已挂掉，本次启动会顺手补起（独立进程），交接退出时不会误杀刚补起的服务。
- 启动失败（Node 版本不够、端口被占用、后端被拦截等）会弹原生错误框写明原因与日志末尾，不会静默失败。
- `config.json` 的 `api_key` 是控制台自己的入站 key；`upstream.api_key` 是 WorkBuddy2API 的 key（用于号池管理 + 导入链接），必须与 `backend\config.json` 的 `api_key` 一致（首次自动创建时已自动对齐）。监听地址与端口可在 `config.json` 的 `listen` 修改。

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

（`node scripts\ui-check.mjs` 跑完后会把各页签截图存到 `%TEMP%\wb2claude-ui-*.png`。）

## 3. 导入官方 CC Switch（核心）

点击左栏「导入 CC Switch」，页面基于 WorkBuddy2API 的地址 / api_key / 模型目录，**实时生成官方 CC Switch 支持的 `ccswitch://v1/import?...` 深链**（不读不写 cc-switch 的数据库）。

| 目标 App | endpoint | apiFormat | 模型 |
|---|---|---|---|
| Claude Code | `http://127.0.0.1:7863` | `openai_chat` | `model` + `sonnetModel` / `opusModel` / `haikuModel` / `fableModel`（页面可下拉选；默认映射见下） |
| Codex | `http://127.0.0.1:7863` | `openai_chat` | `model` 一个默认模型 + `config`(`configFormat=toml`) 写入 `model_reasoning_effort` 思考强度 + `model_catalog_url` 指向同源 `/v1/models`（导入后 Codex `/model` 菜单可列出全部模型） |
| WorkBuddy | `http://127.0.0.1:7863/v1/chat/completions` | `openai_chat` | 只带一个模型；其余模型到 CC Switch 的 WorkBuddy 页补 |

按钮：「打开 CC Switch 导入」= 真正的 `ccswitch://` 链接；「复制链接」= 备用。官方 CC Switch **v4.0.10+** 收到后弹确认框，确认即可导入。

**默认模型映射（国服 + 国际服各两个免费模型）**：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `defaultModel`（`model`） | `cn:deepseek-v4.1-flash` | 默认主模型 |
| `sonnet`（`ANTHROPIC_DEFAULT_SONNET_MODEL`） | `global:deepseek-v4.1-flash` | 国际服免费 |
| `opus`（`ANTHROPIC_DEFAULT_OPUS_MODEL`） | `cn:deepseek-v4.1-flash` | 国服免费 |
| `haiku`（`ANTHROPIC_DEFAULT_HAIKU_MODEL`） | `global:hy4flash-free` | 国际服免费 |
| `fable` | `cn:hy4flash-free` | 国服免费 |
| `codex` | `cn:deepseek-v4.1-flash` | Codex 默认模型 |

**修改会自动保存**：在页面下拉框里改过的模型映射会写入 `config.json` 的 `ccswitch` 字段，重新进入页面或重启应用都不会被重置；点「恢复默认映射」清空保存值、回到上表默认。配置优先级：本次请求参数 > `config.json` 的 `ccswitch` > 内置默认。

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
- 原生壳自带系统托盘图标（显示 / 最小化到系统托盘 / 退出应用）和单实例 Mutex；重复启动时会把已有窗口切到前台。`scripts/client.mjs` 只负责起服务和壳。
- 原生壳还内置**服务监督定时器**（每 5 秒探测 `:8787` / `:7863` 的 `/healthz`，连续失败自动执行 `node scripts/client.mjs --repair` 自愈，恢复后自动刷新页面）；`--repair` 拉起的服务与 `--stop` 停止的服务记录在 `data\services.json`（只在 `start.cmd` 拉起服务时生成，退出/停止后自动删除）。
- 原生壳不可用时（例如系统缺 csc 无法自动编译）自动降级为 `scripts/wbclient-shell.ps1`（PowerShell + WebView2 实现的同款窗口，同样带托盘与单实例；该降级壳不带服务监督）。
- 本项目仅支持 Windows；不存在非 Windows 降级路径。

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
| `GET /panel/api/ccswitch/links` | 生成官方 `ccswitch://` 导入链接（Claude Code / Codex）；可用 `defaultModel/sonnet/opus/haiku/codex/workbuddy` 临时覆盖 |
| `POST /panel/api/ccswitch/selection` | 保存模型映射到 `config.json` 的 `ccswitch` 字段（`{reset:true}` 清空回默认）；`/wbapi/ccswitch/*` 有同款路由供原版面板页面调用 |
| `POST /panel/api/window/minimize` | 把当前号池控制台窗口最小化到系统托盘 |
| `POST /panel/api/pool/accounts/{uid}/{checkin,balance,revive,disable,pause,resume,remove}` | 单号操作 |
| `POST /panel/api/pool/batch/{checkin_all,balance_all,travel_all,activity_all,keepalive_all}` | 批量操作 |
| `POST /panel/api/pool/login/start`、`GET /panel/api/pool/login/poll?state=` | 添加账号（OAuth 设备授权） |

## 7. 配置（config.json）

首次启动若没有 `config.json`，会自动从 `config.example.json` 复制生成；`backend\config.json` 同理（模板 `backend\config.example.json`）。
两份模板的默认 key 互相匹配，本机可直接运行；要改 key 时把 `config.json` 的 `upstream.api_key` 与 `backend\config.json` 的 `api_key` **改成同一个值**。

```jsonc
{
  "listen": "127.0.0.1:8787",          // 控制台 + 旧网关地址
  "api_key": "sk-wb2claude-local-…",   // 控制台入站 key
  "upstream": {
    "base_url": "http://127.0.0.1:7863",
    "api_key": "sk-…"                  // WorkBuddy2API api_key（= backend/config.json 的 api_key）
  },
  "ccswitch": {                         // 导入 CC Switch 的模型映射（页面修改自动保存；缺省用内置默认）
    "defaultModel": "cn:deepseek-v4.1-flash",
    "sonnet": "global:deepseek-v4.1-flash",
    "opus": "cn:deepseek-v4.1-flash",
    "haiku": "global:hy4flash-free",
    "fable": "cn:hy4flash-free",
    "codex": "cn:deepseek-v4.1-flash"
  },
  "models": [ /* 旧 Claude 别名映射；仅旧网关使用 */ ],
  "model_prefixes": [ /* 同上 */ ],
  "default_upstream_model": "cn:deepseek-v4.1-flash",
  "default_effort": "high",
  "max_body_bytes": 67108864,
  "log_requests": true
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
| `start.cmd` | 唯一入口：无黑框启动 `scripts/launch-hidden.ps1` → `scripts/client.mjs` |
| `scripts/client.mjs` | 启动器主体：拉起 / 复用 Go 后端与 Node 网关（独立进程）、自动编译原生壳、管理生命周期、失败弹窗；`--repair` 只补起缺失服务（自愈用）、`--stop` 停掉记录在 `data\services.json` 的服务 |
| `scripts/launch-hidden.ps1` | 隐藏窗口启动 `client.mjs`；3 秒内异常退出时弹窗提示 |
| `scripts/ensure-node.ps1` | 本机缺 Node 20+ 时自动下载官方 LTS 便携版到 `tools\runtime\node\`（镜像优先 + SHA256 校验） |
| `tools/wbclient-shell.cs` / `build-shell.cmd` | 原生桌面壳源码与构建脚本（WebView2 + 托盘 + 单实例 + X 最小化 + 服务监督自愈）；`wbclient-shell.exe` 被忽略，首次启动自动编译 |
| `tools/wv2/` | WebView2 托管 DLL（编译原生壳用，已入库） |
| `backend/` | WorkBuddy2API 上游（Go 源码 + Windows 预编译 `wb2api.exe` + 面板）；运行数据在 `backend/auths`、`backend/data` |
| `src/panel/wb/` | WorkBuddy2API 原版面板静态镜像（启动器打开的就是它） |
| `src/panel/` | 旧自绘单页（保留兼容，启动器不再打开） |
| `src/admin.mjs` | 管理 API + 静态页 + `/wbapi/` 白名单代理 |
| `src/ccswitch-links.mjs` | `ccswitch://` 深链生成（纯函数，单测） |
| `src/server.mjs` / `src/translate.mjs` | 旧 Anthropic 网关（兼容保留） |
| `scripts/wbclient-shell.ps1` | 原生壳不可用时的降级窗口（PowerShell + WebView2） |
| `scripts/launch-hidden.vbs`、`scripts/wbclient-window.ps1`、`scripts/wbclient-tray.ps1`、`src/window-control.mjs` | 旧方案遗留（`start.cmd` 不再使用） |

## 10. 常见问题

**启动相关**

- **双击 `start.cmd` 没反应 / 没开窗口**：先看 `data\launcher.log` 最后几行。正常失败会弹错误框说明原因；若没弹框，多半是 `start.cmd` 没找到 Node.js（安装 Node 20+ 后重试）。常见原因：Node 版本低于 20、端口 7863 / 8787 被占用、`backend\wb2api.exe` 被杀毒软件拦截。
- **电脑没装 Node.js / Node 版本太旧**：不用手动装。`start.cmd` 检测不到 Node 20+ 时会自动下载官方 LTS 便携版到 `tools\runtime\node\`（约 30MB，会先弹一个 6 秒的提示窗）；只有下载失败（比如没网）才会弹窗让你去 nodejs.org 手动安装。想强制重新下载：删掉 `tools\runtime\node\` 目录即可。
- **日志在哪**：`data\launcher.log`（启动器）、`data\wb2claude-client.log`（Node 网关）、`backend\data\wb2api-live.err.log`（Go 后端）。
- **首次启动多等几秒**：首次会自动编译原生壳 `tools\wbclient-shell.exe`（需要系统自带 .NET Framework 的 `csc.exe`），编译结果会被缓存，之后秒开。想手动重编译：删掉 `tools\wbclient-shell.exe` 再启动，或运行 `tools\build-shell.cmd`。
- **窗口弹「WebView2 初始化失败」**：系统缺少 Microsoft Edge WebView2 Runtime，装 Evergreen Runtime 即可。
- **号池是空的 / `/healthz` 返回 503**：`backend\auths\` 里还没有账号。在窗口「账号池 → 添加账号」走一次设备授权登录即可，不用重启。
- **网关 / 后端挂掉了（比如内存不足被系统结束）**：窗口内置监督会在约 10 秒内自动拉起挂掉的服务并刷新页面，不需要手动操作；`data\launcher.log` 里会留下「自动修复」日志。若窗口本身也关了，重新双击 `start.cmd` 即可。
- **再次双击 `start.cmd`**：不会开第二个窗口，而是把已有窗口（包括最小化到托盘的）切到前台；若此时有服务已挂掉，本次启动会顺手把服务补起来（独立进程，交接退出时不会误杀）。
- **退出**：托盘菜单「退出应用」会一并停掉 Node 网关与 Go 后端（含自动修复拉起过的服务）；点窗口 X 只是收进托盘。

**功能相关**

- **点导入没有反应**：确认官方 CC Switch 已安装（注册 `ccswitch://`）；或先「复制链接」到浏览器地址栏。
- **CC Switch 卡片显示「需要路由」**：到 CC Switch 的 设置 → 路由 → 打开总开关 + 对应 App 的路由。
- **积分构成转很久**：`/panel/api/packages` 是逐账号实时查上游（并发 3），慢是正常；失败只会显示在对应账号的 error。
- **用量是空的**：WorkBuddy2API 的用量记录还在累计期，或窗口内没有请求；换「全部历史」看。
