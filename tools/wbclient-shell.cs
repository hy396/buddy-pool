using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Wb2cApp
{
    static class Program
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr hWnd);

        // 已有实例在运行时，把它的窗口（可能藏在托盘里）找出来并切到前台，
        // 这样用户再次双击 start.cmd 时能立刻看到反应，而不是「什么都没发生」。
        static void ActivateExisting(string title)
        {
            IntPtr hwnd = FindWindow(null, title);
            if (hwnd == IntPtr.Zero) return;
            ShowWindow(hwnd, IsIconic(hwnd) ? 9 /* SW_RESTORE */ : 5 /* SW_SHOW */);
            SetForegroundWindow(hwnd);
        }

        // 退出码约定：3 = 已有实例在运行，本次只是把旧窗口切到前台（启动器据此判断为正常交接）
        const int ExitAlreadyRunning = 3;

        [STAThread]
        static int Main(string[] args)
        {
            string url = "http://127.0.0.1:8787/wbpanel/";
            string title = "BuddyPool"; // fixed in binary: avoids command-line encoding issues with CJK
            string nodeBin = "";
            string clientJs = "";
            string configPath = "";
            string gatewayHealth = "";
            string backendHealth = "";
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                string next = i + 1 < args.Length ? args[i + 1] : "";
                if (a == "--url" && next != "") { url = next; i++; }
                else if (a == "--node" && next != "") { nodeBin = next; i++; }
                else if (a == "--client" && next != "") { clientJs = next; i++; }
                else if (a == "--config" && next != "") { configPath = next; i++; }
                else if (a == "--gateway" && next != "") { gatewayHealth = next; i++; }
                else if (a == "--backend" && next != "") { backendHealth = next; i++; }
            }

            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\Wb2cAppShell", out createdNew))
            {
                if (!createdNew)
                {
                    ActivateExisting(title);
                    return ExitAlreadyRunning;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(url, title, nodeBin, clientJs, configPath, gatewayHealth, backendHealth));
            }
            return 0;
        }
    }

    class MainForm : Form
    {
        readonly NotifyIcon tray;
        readonly WebView2 web;
        readonly string nodeBin;
        readonly string clientJs;
        readonly string configPath;
        readonly string gatewayHealth;
        readonly string backendHealth;
        bool reallyExit = false;

        // ── 服务监督（自愈）状态 ──
        // 每 5 秒在后台线程探测一次网关 / 后端；连续 2 次失败就调用
        // `node client.mjs --repair` 把挂掉的服务重新拉起（内存不足被系统结束时靠它恢复），
        // 服务恢复后自动刷新页面；失败按 10s→20s→40s→60s 退避，避免频繁重启。
        System.Threading.Timer watchTimer;
        int watchBusy = 0;
        int failStreak = 0;
        int repairBackoffSec = 10;
        DateTime nextRepairAt = DateTime.MinValue;
        bool wasDown = false;

        public MainForm(string url, string title, string nodeBin, string clientJs, string configPath, string gatewayHealth, string backendHealth)
        {
            this.nodeBin = nodeBin ?? "";
            this.clientJs = clientJs ?? "";
            this.configPath = configPath ?? "";
            this.gatewayHealth = gatewayHealth ?? "";
            this.backendHealth = backendHealth ?? "";

            Text = title;
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1400, 960);
            MinimumSize = new Size(900, 600);
            BackColor = Color.White;

            web = new WebView2 { Dock = DockStyle.Fill };
            Controls.Add(web);

            tray = new NotifyIcon
            {
                Icon = SystemIcons.Application,
                Text = title,
                Visible = true,
            };
            var menu = new ContextMenuStrip();
            var show = new ToolStripMenuItem("显示 BuddyPool");
            show.Click += (s, e) => { Show(); WindowState = FormWindowState.Normal; Activate(); };
            var hide = new ToolStripMenuItem("最小化到系统托盘");
            hide.Click += (s, e) => Hide();
            var exit = new ToolStripMenuItem("退出应用");
            exit.Click += (s, e) =>
            {
                reallyExit = true;
                tray.Visible = false;
                // 兜底清理：后台启动器若还活着它会自己停服务；若它已意外退出，靠 --stop 停掉记录在案的服务
                RunClientQuietly("--stop", 3000);
                Close();
            };
            menu.Items.Add(show);
            menu.Items.Add(hide);
            menu.Items.Add(exit);
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => { Show(); WindowState = FormWindowState.Normal; Activate(); };

            FormClosing += (s, e) =>
            {
                if (!reallyExit)
                {
                    e.Cancel = true;
                    Hide();
                    tray.ShowBalloonTip(2000, title, "已最小化到系统托盘，双击托盘图标恢复", ToolTipIcon.Info);
                }
            };

            Shown += async (s, e) =>
            {
                try
                {
                    // Let WebView2 create its default environment (uses the installed runtime).
                    await web.EnsureCoreWebView2Async(null);
                    // 渲染进程被系统结束（内存不足等）或卡死时自动重载页面
                    web.CoreWebView2.ProcessFailed += (s2, e2) =>
                    {
                        try
                        {
                            if (e2.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited
                                || e2.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive
                                || e2.ProcessFailedKind == CoreWebView2ProcessFailedKind.FrameRenderProcessExited)
                            {
                                web.Reload();
                            }
                        }
                        catch { }
                    };
                    web.CoreWebView2.Navigate(url);
                }
                catch (Exception ex)
                {
                    MessageBox.Show("WebView2 初始化失败：\n" + ex.Message, Text,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            };

            // 只有拿到监督参数（由启动器传入）才启用自愈
            if (this.nodeBin != "" && this.clientJs != "" && (this.gatewayHealth != "" || this.backendHealth != ""))
            {
                watchTimer = new System.Threading.Timer(delegate { OnWatchTick(); }, null, 5000, 5000);
            }
        }

        void OnWatchTick()
        {
            if (Interlocked.CompareExchange(ref watchBusy, 1, 0) != 0) return;
            try
            {
                bool gwOk = ProbeHealth(gatewayHealth);
                bool beOk = ProbeHealth(backendHealth);
                if (gwOk && beOk)
                {
                    failStreak = 0;
                    repairBackoffSec = 10;
                    if (wasDown)
                    {
                        wasDown = false;
                        // 服务恢复后自动刷新页面，用户不用手动按 F5
                        try { BeginInvoke(new Action(ReloadPage)); } catch { }
                    }
                    return;
                }
                wasDown = true;
                failStreak++;
                // 连续两次失败才修复，避免瞬时抖动误触发
                if (failStreak < 2) return;
                if (DateTime.UtcNow < nextRepairAt) return;
                nextRepairAt = DateTime.UtcNow.AddSeconds(repairBackoffSec);
                repairBackoffSec = Math.Min(60, repairBackoffSec * 2);
                RunClientQuietly("--repair", 60000);
            }
            finally
            {
                Interlocked.Exchange(ref watchBusy, 0);
            }
        }

        void ReloadPage()
        {
            try
            {
                if (!IsDisposed && web != null && web.CoreWebView2 != null) web.CoreWebView2.Reload();
            }
            catch { }
        }

        // 探测 /healthz：收到任何 HTTP 响应（含 503 空号池）都算进程活着，只有连不上/超时才算挂了
        static bool ProbeHealth(string url)
        {
            if (string.IsNullOrEmpty(url)) return true;
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = 1500;
                req.ReadWriteTimeout = 1500;
                req.AllowAutoRedirect = false;
                req.Proxy = null; // 本机回环，绕开系统代理
                using (var resp = (HttpWebResponse)req.GetResponse()) { return true; }
            }
            catch (WebException ex)
            {
                return ex.Response != null;
            }
            catch
            {
                return false;
            }
        }

        // 以隐藏窗口方式运行 `node client.mjs <模式>`，最多等待 waitMs 毫秒
        void RunClientQuietly(string modeArg, int waitMs)
        {
            if (string.IsNullOrEmpty(nodeBin) || string.IsNullOrEmpty(clientJs)) return;
            try
            {
                string a = "\"" + clientJs + "\" " + modeArg;
                if (!string.IsNullOrEmpty(configPath)) a += " --config \"" + configPath + "\"";
                var psi = new ProcessStartInfo(nodeBin, a);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.WorkingDirectory = Path.GetDirectoryName(clientJs);
                using (var p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(waitMs);
                }
            }
            catch { }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (watchTimer != null)
                {
                    try { watchTimer.Dispose(); } catch { }
                    watchTimer = null;
                }
                if (tray != null)
                {
                    tray.Visible = false;
                    tray.Dispose();
                }
            }
            base.Dispose(disposing);
        }
    }
}
