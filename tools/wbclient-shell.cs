using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Wb2cApp
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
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
                if (!createdNew) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(url, title));
            }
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
