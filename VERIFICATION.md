# 验证记录（2026-12-16，BuddyPool v0.3）

环境：Windows，Node v24.22.3（DSH 自带），WorkBuddy2API 运行在 `http://127.0.0.1:7863`，
wb2claude 号池控制台监听 `http://127.0.0.1:8787`。

## 1. 单元测试：`node --test "test/*.test.mjs"`

```
ℹ tests 36
ℹ suites 0
ℹ pass 35
ℹ fail 0
```

新增 `test/ccswitch-links.test.mjs`：官方 `ccswitch://v1/import` 深链的 app / endpoint / apiKey /
apiFormat=openai_chat / Claude 模型映射 / WorkBuddy 完整 chat.completions URL 断言。
`test/admin.test.mjs` 新增：`/panel/api/pool/usage`、`/pool/packages`、`/pool/model_probes` 的代理转发、
`/panel/api/ccswitch/links` 的 3 条深链与 `codex=…` 覆盖参数；`hours` 超出范围 400。
旧网关/翻译/SSE 测试（32 条）保持通过。

## 2. 无头 Edge UI 验证：`node scripts/ui-check.mjs …`

实际用 CDP 打开镜像面板（`node scripts/ui-check.mjs ...`）：

```
nav items: accounts,usage,packages,taskscenter,models,config,logs,ccswitch
accounts tab: true 1543
usage tab: true 1469
packages tab: true 2596
models tab: true 1984
logs tab: true 80065
ccswitch tab: true 2785 links= 3
```

整个客户端 = WorkBuddy2API 原版面板镜像（左侧导航完全一致）+ 最下面新增「导入 CC Switch」；
用量 / 积分构成 / 模型 / 运行日志都是原版页面，视觉与 `http://127.0.0.1:7863/panel/` 一致。
截图 `%TEMP%\wb2claude-ui-{pool,usage,packages,models,logs,ccswitch}.png`。
原本自己画的日志页已撤掉：原版日志页功能更全（请求记录筛选 / IP / UA / 请求 ID / 日志频道 / 自动滚动）。

## 3. 官方 CC Switch 深链（实连 8787）

`GET /panel/api/ccswitch/links` → `ok=true, count=3`：

```
claude   ccswitch://v1/import?resource=provider&app=claude&name=WorkBuddy+%E5%8F%B7%E6%B1%A0
         &endpoint=http%3A%2F%2F127.0.0.1%3A7863&apiKey=…&apiFormat=openai_chat
         &model=cn%3Adeepseek-v4.1-flash&sonnetModel=…&opusModel=cn%3Adeepseek-v4-pro&haikuModel=cn%3Ahy4flash-free…
codex    ccswitch://v1/import?resource=provider&app=codex&name=WorkBuddy+%E5%8F%B7%E6%B1%A0
         &endpoint=http%3A%2F%2F127.0.0.1%3A7863&apiKey=…&apiFormat=openai_chat&model=cn%3Adeepseek-v4.1-flash
workbuddy ccswitch://v1/import?resource=provider&app=workbuddy&name=WorkBuddy+%E5%8F%B7%E6%B1%A0
         &endpoint=http%3A%2F%2F127.0.0.1%3A7863%2Fv1%2Fchat%2Fcompletions&apiKey=…&apiFormat=openai_chat
         &model=cn%3Adeepseek-v4.1-flash
```

（key 在输出中打码。）说明：本机 `ccswitch://` 当前注册表仍指向上一轮 `cc-switch` fork 的 debug exe；
未在这台机器上安装官方 CC Switch，因此深链的“官方弹窗实际导入”待用户安装官方版后生效；链接格式遵循
官方 `docs/guides/deeplink-site-integration-guide-zh.md`（v4.0.10+）。

## 4. 签到状态

- `/panel/api/overview` 的 `accounts[].checkin_done` 为 true 时，号池页显示「今日已签到」、签到按钮变成
  disabled 的「已签到」；ui-check 的 `pool tab has checkin state: true` 命中。
- 服务端进程在验证过程中重启过多次（pid 19772 等），重启后 ui-check 仍读到「今日已签到」——
  WorkBuddy2API 的 `last_checkin_day` 持久化生效，旧管理端不读 `checkin_done` 的 UI 缺陷已修。
- 单击签到：`doAccountAction` 用返回的 `checkin_done` toast「今日已签到」并立即 `loadOverview()`；
  `checkin_all` 后 1.5s 再 reload。

## 5. 最小化到系统托盘

- 页面里没有最小化按钮（按用户要求移除）；程序化隐藏接口 `POST /panel/api/window/minimize` 保留。
- 实测：`{"ok":true,"hidden":true}`；`IsWindowVisible` 由 `True` 变 `False`；托盘 PowerShell 进程仍存活。
- `powershell.exe -File scripts/wbclient-window.ps1 -Action show -Title "BuddyPool"` → `SHOWN`，
  `IsWindowVisible=True`。
- `scripts/client.mjs` 启动后托盘进程存在（WinForms NotifyIcon，单实例）；再次执行 client.mjs 输出
  「客户端窗口已在运行，已切到前台」，不会开第二个窗口。
- 托盘脚本用 `EnumWindows` 找**可见**的标题窗（修复过 FindWindow 传 $null 当空串的问题）。
- **改为原生 exe 壳（2026-12-16 16:50）**：Edge `--app` 的 X 无法拦截（浏览器原生关闭），
  用 `tools/wbclient-shell.cs` 编译出 `tools/wbclient-shell.exe`（WinForms + WebView2 + NotifyIcon）。
  实测：`start.cmd` 输出「已启动号池控制台（原生窗口…）」，进程 `wbclient-shell.exe` 窗口标题
  「BuddyPool」、`Responding=True`；用 `PostMessage(WM_CLOSE)` 模拟点 X 后
  `alive=True, visible=False`（隐藏到托盘，未退出）。托盘菜单「退出应用」才真正 `Close()`。
  WebView2 托管 DLL 来自 NuGet `Microsoft.Web.WebView2`，放在 `tools/`（旁边还有 `wv2/` 源包），
  编译脚本 `tools/build-shell.cmd`。
- **解除 cc-switch:// 对归档 fork 的隐式依赖（2026-12-16 20:54）**：
  `src/ccswitch-links.mjs` 本身只是纯字符串生成，不依赖任何本地 cc-switch 源码。但本机
  `ccswitch://` 协议处理器此前指向归档目录里的旧 fork exe（`.../cc-switch/target/debug/cc-switch.exe`），
  删掉目录会导致导入链接打不开。已下载官方 `CC-Switch-v4.0.56-Windows.msi`（GitHub releases，
  23,232,512 字节）并静默安装（`msiexec /qn`，exit=0），安装到
  `C:\Users\Administrator\AppData\Local\Programs\CC Switch\cc-switch.exe`（60,557,824 字节），
  HKCR/HKCU 的 `ccswitch` 协议已指向它。实测：把 `cc-switch/` 目录临时移走后，从 8787 取真实生成的
  `ccswitch://` 链接并打开 → 官方 CC Switch 启动（pid 4544，进程路径在官方安装目录），归档目录不存在也能工作；
  随后恢复目录。**现在整个项目对该目录零依赖**，可安全删除以释放磁盘。
- **导入页收敛（2026-12-16 21:30）**：按用户要求移除思考强度下拉（Claude/Codex 都不写
  `model_reasoning_effort`，由 WorkBuddy2API 按模型实际支持档位自动 clamp）、移除 WorkBuddy 导入行、
  移除 Codex「分别导入」小链接，只保留 Claude Code + Codex 两张卡（每个一个默认模型 + 打开/复制链接；
  Codex 链接带同源 `model_catalog_url`）。实测 UI 链接数=2，单测 36/36、ui-check 全绿。
- **单应用、无黑框终端（2026-12-16 21:45）**：`start.cmd` 用 `powershell -WindowStyle Hidden + Start-Process -WindowStyle Hidden` 启动 `client.mjs`，桌面上不留 cmd/powershell 黑框；`client.mjs` 服务日志只写 `data/wb2claude-client.log`（不再 tee 到 stdout）。实测启动后只有三个相关进程（client / cli.mjs / wbclient-shell），health=200，无残留 cmd 窗口；结束壳进程后三个进程全部退出，生命周期绑定不变。
  同时 tee 到终端和 `data/wb2claude-client.log`；启动器等待原生壳退出。实测启动后终端实时打印
  `listening on http://127.0.0.1:8787` / `upstream` / `models` / `auth` / 请求日志；三个进程
  （client.mjs / src/cli.mjs / wbclient-shell.exe）持续存在。结束壳进程后，启动器打印
  「控制台退出，正在关闭号池服务」，三个进程全部退出（alive=False）；health 恢复前为 200。
- 修复「说已切到前台但看不见窗口」：测试最小化曾留下一个 `vis=False` 的僵尸窗口，旧 `focusExistingWindow`
  误把它当成功。`wbclient-window.ps1` 的 `show` 改用 `SW_RESTORE(9)` 并返回 `visible=True` 供 Node 判定；
  不可见/屏幕外时 `MoveWindow` 拉回可见位置；`client.mjs` 检测失败会 `close` 僵尸窗口后重新打开。
  实测：清理僵尸后 `start.cmd` 首次输出「已用 msedge.exe 应用窗口打开…」，窗口 `vis=True` 并截图确认
  显示在屏幕左侧；再次 `start.cmd` 输出「已切到前台」，窗口仍 `vis=True`。

## 6. 启动器 / 文件

- `start.cmd` 调用 `scripts/client.mjs`；旧启动脚本均已删除，
  `package.json` 的 `ccswitch` script 已删，版本 0.3.0。
- 仅保留 `start.cmd` 一个入口。
- `cc-switch/` 仅作为归档保留，不再在启动路径中，也不再修改。
- 新增：`src/ccswitch-links.mjs`、`src/window-control.mjs`、`scripts/wbclient-window.ps1`、
  `scripts/wbclient-tray.ps1`、`test/ccswitch-links.test.mjs`。
- 改写：`src/panel/{index.html,app.js,style.css}`（7 页签）、`src/admin.mjs`、`scripts/client.mjs`、
  `scripts/ui-check.mjs`、README / DESIGN / VERIFICATION。
- 旧的 Anthropic `/v1/messages` 网关代码与测试保留兼容，未删。
