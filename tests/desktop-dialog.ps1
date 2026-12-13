# Developer-only test helper. Run in its own PowerShell process, passing the
# Electron main process ID, never the renderer or the PowerShell process ID.
#   -ProcessId 123 -Action openDirectory -Path '<path-to-game-dir>'
#   -ProcessId 123 -Action save -Path '<path-to-output.png>'
#   -ProcessId 123 -Action cancel
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1, 2147483647)][int]$ProcessId,
    [Parameter(Mandatory)][ValidateSet('openDirectory', 'save', 'cancel')][string]$Action,
    [string]$Path,
    [ValidateRange(1, 120)][int]$TimeoutSeconds = 15
)

$ErrorActionPreference = 'Stop'
try {
    # Keep the original process handle open. PID reuse must not retarget a test.
    $target = [System.Diagnostics.Process]::GetProcessById($ProcessId)
    $null = $target.Handle
    if ($target.HasExited) { throw 'Electron main process has already exited.' }
    if ($Action -eq 'cancel') {
        if ($Path) { throw 'Do not specify a path for cancel.' }
    } else {
        if ($Path -notmatch '^(?:[a-z]:[\\/]|\\\\[^\\.?/][^\\/]*\\[^\\/]+(?:\\|$))' -or
            $Path.Substring(2) -match '[:*?"<>|\x00-\x1f]') {
            throw 'An absolute Windows filesystem path is required.'
        }
        $Path = [System.IO.Path]::GetFullPath($Path)
        if ($Action -eq 'openDirectory') {
            if (-not [System.IO.Directory]::Exists($Path)) { throw 'Folder does not exist.' }
        } elseif ([System.IO.Path]::GetExtension($Path) -ne '.png' -or
            -not [System.IO.Directory]::Exists([System.IO.Path]::GetDirectoryName($Path)) -or
            (Test-Path -LiteralPath $Path)) {
            throw 'Save requires a new .png in an existing folder.'
        }
    }

    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class MapperDesktopDialog
{
    private delegate bool WindowVisitor(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor callback, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowVisitor callback, IntPtr state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder result, int capacity);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr command, IntPtr control);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW", ExactSpelling=true)]
    private static extern IntPtr WriteText(IntPtr hwnd, uint msg, IntPtr size, string path, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="SendMessageTimeoutW", ExactSpelling=true)]
    private static extern IntPtr ReadText(IntPtr hwnd, uint msg, IntPtr size, StringBuilder text, uint flags, uint timeout, out IntPtr result);

    private static bool Owned(Process owner, IntPtr hwnd)
    {
        uint id;
        return hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out id) != 0 &&
               id == owner.Id && !owner.HasExited;
    }

    private static string ClassName(IntPtr hwnd)
    {
        var name = new StringBuilder(80);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    private static IntPtr FindWindow(Process owner)
    {
        var matches = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (Owned(owner, hwnd) && IsWindowVisible(hwnd) && IsWindowEnabled(hwnd) &&
                ClassName(hwnd) == "#32770") matches.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        if (matches.Count > 1) throw new InvalidOperationException("Multiple enabled dialogs in the specified PID.");
        return matches.Count == 0 ? IntPtr.Zero : matches[0];
    }

    private static bool Ready(Process owner, IntPtr hwnd, IntPtr child)
    {
        return Owned(owner, child) && IsChild(hwnd, child) && IsWindowVisible(child) && IsWindowEnabled(child);
    }

    private sealed class Controls
    {
        public IntPtr edit;
        public IntPtr button;
        public bool shell;
    }

    private static Controls FindControls(Process owner, IntPtr hwnd, int code)
    {
        var result = new Controls();
        var edits = new List<IntPtr>();
        EnumChildWindows(hwnd, delegate(IntPtr child, IntPtr unused) {
            if (!Owned(owner, child) || !IsWindowVisible(child)) return true;
            var kind = ClassName(child);
            var id = GetDlgCtrlID(child);
            var parent = GetParent(child);
            if (kind == "SHELLDLL_DefView" || kind == "DUIViewWndClassName") result.shell = true;
            if (kind == "Button" && parent == hwnd && id == code) result.button = child;
            if (kind != "Edit" || !Owned(owner, parent)) return true;
            // The folder picker uses edt1 (1152). A save dialog may instead
            // use an Edit (1001) in a floating filename combo.
            var grandparent = GetParent(parent);
            if ((parent == hwnd && id == 1152) ||
                (id == 1001 && ClassName(parent) == "ComboBox" &&
                 (GetDlgCtrlID(parent) == 1148 || (Owned(owner, grandparent) &&
                    ClassName(grandparent) == "FloatNotifySink")))) edits.Add(child);
            return true;
        }, IntPtr.Zero);
        if (edits.Count > 1) throw new InvalidOperationException("Multiple filename fields.");
        if (edits.Count == 1) result.edit = edits[0];
        return result;
    }

    private static void EnsureTarget(string action, string path)
    {
        if (action == "save") {
            if (!Directory.Exists(Path.GetDirectoryName(path)) || File.Exists(path) || Directory.Exists(path))
                throw new IOException("Save destination changed. Refusing to overwrite.");
        } else if (action == "opendirectory" && !Directory.Exists(path)) {
            throw new DirectoryNotFoundException("Selected folder no longer exists.");
        }
    }

    public static void Run(Process owner, string action, string path, int seconds)
    {
        var clock = Stopwatch.StartNew();
        int limit = seconds * 1000;
        int code = action == "cancel" ? 2 : 1;
        string stage = "waiting for the specified PID's file dialog";
        while (!owner.HasExited && clock.ElapsedMilliseconds < limit) {
            Thread.Sleep(80);
            var hwnd = FindWindow(owner);
            if (hwnd == IntPtr.Zero) continue;
            var c = FindControls(owner, hwnd, code);
            // In particular never act on a warning or overwrite prompt.
            stage = "waiting for shell=" + c.shell + ", filename=" + c.edit + ", button=" + c.button;
            if (!c.shell || !Ready(owner, hwnd, c.edit) || !Owned(owner, c.button)) continue;
            if (code == 1) {
                EnsureTarget(action, path);
                if (FindWindow(owner) != hwnd || !Ready(owner, hwnd, c.edit) || clock.ElapsedMilliseconds >= limit) continue;
                // WM_SETTEXT, WM_GETTEXT. Abort a hung message rather than
                // enumerating the shell's potentially slow accessibility tree.
                IntPtr result;
                if (WriteText(c.edit, 0x000c, IntPtr.Zero, path, 3, 1200, out result) == IntPtr.Zero || result == IntPtr.Zero)
                    throw new IOException("Could not fill the file dialog.");
                Thread.Sleep(160);
                var text = new StringBuilder(path.Length + 16);
                if (!Ready(owner, hwnd, c.edit) ||
                    ReadText(c.edit, 0x000d, new IntPtr(text.Capacity), text, 3, 1200, out result) == IntPtr.Zero ||
                    !String.Equals(text.ToString(), path, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Dialog path readback mismatch; refusing to confirm.");
            }
            EnsureTarget(action, path);
            if (FindWindow(owner) != hwnd || !Ready(owner, hwnd, c.button) ||
                GetDlgCtrlID(c.button) != code || clock.ElapsedMilliseconds >= limit)
                throw new InvalidOperationException("Dialog changed or timed out before confirmation.");
            // BM_CLICK on IDOK / IDCANCEL. No system input or focus changes.
            if (!PostMessage(c.button, 0x00f5, IntPtr.Zero, IntPtr.Zero))
                throw new InvalidOperationException("Dialog command could not be sent.");
            while (clock.ElapsedMilliseconds < limit) {
                Thread.Sleep(80);
                if (owner.HasExited) throw new InvalidOperationException("Electron exited during the dialog test.");
                if (!Owned(owner, hwnd) || !IsWindowVisible(hwnd)) return;
            }
            throw new TimeoutException("The file dialog did not close after submission.");
        }
        throw new TimeoutException("Electron dialog timed out: " + stage);
    }
}
'@
    [MapperDesktopDialog]::Run($target, $Action.ToLowerInvariant(), $Path, $TimeoutSeconds)
    Write-Output "Electron PID $ProcessId file dialog closed ($Action)."
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
