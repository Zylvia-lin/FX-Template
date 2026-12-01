using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Text;

internal sealed class ServerService : ServiceBase
{
    private static readonly string ProgramDirectory = AppDomain.CurrentDomain.BaseDirectory;
    private static readonly string LogDirectory = Path.Combine(ProgramDirectory, "logs");
    private static readonly string LogFile = Path.Combine(LogDirectory, "service.log");
    private readonly string config;
    private Process worker;
    private volatile bool stopping;

    private ServerService(string configPath)
    {
        config = Path.GetFullPath(configPath);
        ServiceName = "VfxTemplateLibrary";
        CanStop = true;
        CanShutdown = true;
    }

    private static int Main(string[] args)
    {
        if (args.Length != 1 || Environment.UserInteractive)
        {
            const string message = "请通过 Windows 服务管理器启动 VfxTemplateLibrary。前台运行请打开 VfxTemplateServer.exe。";
            Console.Error.WriteLine(message);
            try
            {
                Directory.CreateDirectory(LogDirectory);
                WriteLog(message);
            }
            catch (IOException) { Console.Error.WriteLine("无法写入日志目录 " + LogDirectory); }
            catch (UnauthorizedAccessException) { Console.Error.WriteLine("无法写入日志目录 " + LogDirectory); }
            if (Environment.UserInteractive && !Console.IsInputRedirected)
            {
                Console.Error.WriteLine("按回车关闭。");
                Console.ReadLine();
            }
            return 2;
        }
        ServiceBase.Run(new ServerService(args[0]));
        return 0;
    }

    private static void WriteLog(string message)
    {
        File.AppendAllText(LogFile, DateTimeOffset.Now.ToString("o") + " " + message + Environment.NewLine);
    }

    protected override void OnStart(string[] ignored)
    {
        var executable = Path.Combine(ProgramDirectory, "VfxTemplateServer.exe");
        Directory.CreateDirectory(LogDirectory);
        var process = new Process
        {
            StartInfo = new ProcessStartInfo(executable, "\"" + config + "\"")
            {
                WorkingDirectory = ProgramDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            },
            EnableRaisingEvents = true
        };
        Action<string> append = line =>
        {
            if (line == null) return;
            lock (this) WriteLog(line);
        };
        process.OutputDataReceived += (sender, eventArgs) => append(eventArgs.Data);
        process.ErrorDataReceived += (sender, eventArgs) => append(eventArgs.Data);
        process.Exited += (sender, eventArgs) =>
        {
            if (stopping) return;
            append("Backend exited with code " + process.ExitCode);
            Environment.Exit(1);
        };
        worker = process;
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    protected override void OnStop()
    {
        stopping = true;
        if (worker == null) return;
        if (!worker.HasExited)
        {
            RequestAdditionalTime(30000);
            try { worker.StandardInput.WriteLine("stop"); worker.StandardInput.Flush(); }
            catch (IOException) { }
            if (!worker.WaitForExit(25000)) worker.Kill();
        }
        worker.Dispose();
    }

    protected override void OnShutdown() { OnStop(); }
}
