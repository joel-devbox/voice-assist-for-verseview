// Voice Assist for VerseVIEW — Native Windows Launcher (replaces VBScript)
// Zero console window, single-instance Mutex, Windows Job Object cleanup,
// prefers bundled portable Node (runtime\node\node.exe) and falls back to PATH.
using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace VoiceAssistLauncher
{
    internal static class Program
    {
        private const string MutexName = @"Local\VoiceAssistForVerseVIEW_SingleInstance_v1";
        private const int DefaultPort = 3737;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        private static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return IntPtr.Zero;

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
            return job;
        }

        private static string FindNodeExecutable(string appDir)
        {
            string bundled = Path.Combine(appDir, "runtime", "node", "node.exe");
            if (File.Exists(bundled)) return bundled;

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try
                {
                    string cand = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(cand)) return cand;
                }
                catch { }
            }
            return null;
        }

        private static void OpenBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var ar = client.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(200);
                    if (ok && client.Connected)
                    {
                        client.EndConnect(ar);
                        return true;
                    }
                }
            }
            catch { }
            return false;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool noBrowser = false;
            int port = DefaultPort;
            foreach (string a in args)
            {
                if (string.Equals(a, "--no-browser", StringComparison.OrdinalIgnoreCase)) noBrowser = true;
                else if (a.StartsWith("--port=", StringComparison.OrdinalIgnoreCase))
                {
                    int parsed;
                    if (int.TryParse(a.Substring(7), out parsed) && parsed > 0) port = parsed;
                }
            }
            string envPort = Environment.GetEnvironmentVariable("PORT");
            int envPortParsed;
            if (!string.IsNullOrEmpty(envPort) && int.TryParse(envPort, out envPortParsed) && envPortParsed > 0)
            {
                port = envPortParsed;
            }
            string url = "http://127.0.0.1:" + port;

            bool createdNew;
            using (var mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Single instance already running: focus/open the UI and exit cleanly
                    if (!noBrowser) OpenBrowser(url);
                    return 0;
                }

                string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
                string serverJs = Path.Combine(appDir, "server.js");
                if (!File.Exists(serverJs))
                {
                    MessageBox.Show(
                        "Could not find server.js in:\n" + appDir + "\n\nPlease reinstall Voice Assist for VerseVIEW.",
                        "Voice Assist for VerseVIEW",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                string nodeExe = FindNodeExecutable(appDir);
                if (string.IsNullOrEmpty(nodeExe))
                {
                    MessageBox.Show(
                        "Node.js was not found.\n\nPlease install Node.js 22+ LTS (or use the self-contained Setup.exe installer).",
                        "Voice Assist for VerseVIEW",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                IntPtr job = CreateKillOnCloseJob();
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = "\"" + serverJs + "\"",
                        WorkingDirectory = appDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden,
                    };
                    psi.EnvironmentVariables["VV_RELEASE"] = "1";
                    psi.EnvironmentVariables["VV_WINDOWLESS"] = "1";
                    psi.EnvironmentVariables["VV_OPEN_BROWSER"] = noBrowser ? "0" : "1";
                    psi.EnvironmentVariables["PORT"] = port.ToString();

                    using (var proc = Process.Start(psi))
                    {
                        if (proc == null) return 1;
                        if (job != IntPtr.Zero)
                        {
                            AssignProcessToJobObject(job, proc.Handle);
                        }
                        proc.WaitForExit();
                        return proc.ExitCode;
                    }
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Failed to start Voice Assist for VerseVIEW:\n" + ex.Message,
                        "Voice Assist for VerseVIEW",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }
                finally
                {
                    if (job != IntPtr.Zero) CloseHandle(job);
                    try { mutex.ReleaseMutex(); } catch { }
                }
            }
        }
    }
}
