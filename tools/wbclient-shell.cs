using System;
using System.Drawing;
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
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--url") url = args[i + 1];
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
                Application.Run(new MainForm(url, title));
            }
            return 0;
        }
    }

    class MainForm : Form
    {
        readonly NotifyIcon tray;
        readonly WebView2 web;
        bool reallyExit = false;

        public MainForm(string url, string title)
        {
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
            exit.Click += (s, e) => { reallyExit = true; tray.Visible = false; Close(); };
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
                    web.CoreWebView2.Navigate(url);
                }
                catch (Exception ex)
                {
                    MessageBox.Show("WebView2 初始化失败：\n" + ex.Message, Text,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            };
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && tray != null)
            {
                tray.Visible = false;
                tray.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
