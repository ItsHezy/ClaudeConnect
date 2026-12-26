// A quiet look at the window of the Claude desktop app, for desk.mjs. It runs only while something has happened from the phone that the app does not show yet.
// It tells when that window comes to the front and whether somebody is at the PC. It can ask the app to load its window again, the way F5 does, and
// open a chat in it. It reads nothing but the window's title.
// It talks over stdin and stdout, one line each. Written for the compiler that comes with Windows (C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class Desk {
  delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct Box { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct Spot { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Idle { public uint size, time; }
  [StructLayout(LayoutKind.Sequential)] struct Screen { public int size; public Box all, work; public uint flags; }
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box r);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Spot p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint which);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int how);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Idle i);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint how);
  [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] static extern bool GetMonitorInfo(IntPtr m, ref Screen s);

  static string Kind(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }
  static string Title(IntPtr h) { var s = new StringBuilder(400); GetWindowText(h, s, 400); return s.ToString(); }
  static readonly Dictionary<uint, bool> whose = new Dictionary<uint, bool>();
  static bool Ours(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    bool yes;
    if (whose.TryGetValue(pid, out yes)) return yes;
    try { using (var p = Process.GetProcessById((int)pid)) yes = string.Equals(p.ProcessName, "claude", StringComparison.OrdinalIgnoreCase); } catch { return false; }
    return whose[pid] = yes;
  }

  /** The app's main window, also when it is minimised or hidden behind its icon. */
  static IntPtr Find() {
    IntPtr best = IntPtr.Zero; long most = 0;
    EnumWindows((h, l) => {
      Box r;
      if (Kind(h) != "Chrome_WidgetWin_1" || !Ours(h) || !Title(h).EndsWith("Claude") || !GetWindowRect(h, out r)) return true;
      long size = (IsWindowVisible(h) ? 1L << 40 : 0) + (IsIconic(h) ? 1L << 30 : (long)(r.R - r.L) * (r.B - r.T));
      if (size > most) { most = size; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }

  static double Quiet() { var i = new Idle(); i.size = 8; GetLastInputInfo(ref i); return unchecked((uint)Environment.TickCount - i.time) / 1000.0; }

  /** Another program fills the whole screen: a game, a film, a talk. */
  static bool Full(IntPtr front, IntPtr claude) {
    if (front == IntPtr.Zero || front == claude) return false;
    string kind = Kind(front);
    Box r; var s = new Screen(); s.size = Marshal.SizeOf(typeof(Screen));
    if (kind == "Progman" || kind == "WorkerW" || !GetWindowRect(front, out r) || !GetMonitorInfo(MonitorFromWindow(front, 2), ref s)) return false;
    return r.L <= s.all.L && r.T <= s.all.T && r.R >= s.all.R && r.B >= s.all.B;
  }

  /** Most of the window can be seen, wherever the keyboard is. Someone with two screens often has it like that. */
  static bool Seen(IntPtr h) {
    Box r;
    if (h == IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h) || !GetWindowRect(h, out r)) return false;
    int hits = 0;
    for (int i = 1; i < 4; i++) for (int j = 1; j < 4; j++) if (GetAncestor(WindowFromPoint(new Spot { X = r.L + (r.R - r.L) * i / 4, Y = r.T + (r.B - r.T) * j / 4 }), 2) == h) hits++;
    return hits > 5;
  }

  static bool Front(IntPtr h) {
    for (int i = 0; i < 3 && GetForegroundWindow() != h; i++) {
      uint none, me = GetCurrentThreadId(), other = GetWindowThreadProcessId(GetForegroundWindow(), out none);
      bool tied = other != 0 && other != me && AttachThreadInput(me, other, true);
      SetForegroundWindow(h);
      if (tied) AttachThreadInput(me, other, false);
      Thread.Sleep(60);
    }
    return GetForegroundWindow() == h;
  }

  /** The app only takes the key when it has the keyboard. If something else has it, that gets it back right away. */
  static bool Reload(IntPtr claude, IntPtr front) {
    if (front != claude && !Front(claude)) { if (front != IntPtr.Zero) Front(front); return false; }
    PostMessage(claude, 0x100, (IntPtr)0x74, (IntPtr)0x003F0001);
    Thread.Sleep(40);
    PostMessage(claude, 0x101, (IntPtr)0x74, unchecked((IntPtr)(int)0xC03F0001));
    if (front == claude || front == IntPtr.Zero) return true;
    Thread.Sleep(120);
    Front(front);
    return true;
  }

  static string Text(string s) {
    var b = new StringBuilder("\"");
    foreach (char c in s) if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < ' ' || c > 126) b.Append("\\u").Append(((int)c).ToString("x4")); else b.Append(c);
    return b.Append('"').ToString();
  }
  static void Say(string line) { lock (whose) { Console.Out.Write(line + "\n"); Console.Out.Flush(); } }

  static readonly Queue<string> asked = new Queue<string>();
  static bool over;
  static readonly Regex Link = new Regex("^claude://(resume\\?session=[0-9a-f-]{36}|claude\\.ai/epitaxy/local_[0-9A-Za-z_-]{8,80})$");

  public static void Run(double away) {
    SetProcessDpiAwarenessContext((IntPtr)(-4));
    var ears = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) lock (asked) asked.Enqueue(line);
      over = true;
    });
    ears.IsBackground = true;
    ears.Start();
    IntPtr claude = IntPtr.Zero, before = IntPtr.Zero;
    bool small = false;
    string said = "";
    for (int round = 0; !over; round++, Thread.Sleep(Quiet() >= away ? 600 : 200)) {
      if (!IsWindow(claude) || round % 25 == 0) { if (round % 25 == 0) whose.Clear(); claude = Find(); }
      IntPtr front = GetForegroundWindow();
      double quiet = Quiet();
      string now = "{\"app\":" + (claude != IntPtr.Zero ? "true" : "false") + ",\"front\":" + (claude != IntPtr.Zero && front == claude ? "true" : "false")
        + ",\"seen\":" + (Seen(claude) ? "true" : "false") + ",\"still\":" + (quiet >= 3 ? "true" : "false") + ",\"calm\":" + (quiet >= 10 ? "true" : "false") + ",\"away\":" + (quiet >= away ? "true" : "false") + ",\"full\":" + (Full(front, claude) ? "true" : "false")
        + ",\"title\":" + Text(claude == IntPtr.Zero ? "" : Title(claude)) + "}";
      if (now != said) Say(said = now);
      string wish = null;
      lock (asked) if (asked.Count > 0) wish = asked.Dequeue();
      if (wish == null) continue;
      if (wish == "reload" && claude != IntPtr.Zero) {
        if (!Reload(claude, front)) Say("{\"stuck\":true}");
      } else if (wish == "mark") {
        before = front == claude ? IntPtr.Zero : front;
        small = IsIconic(claude) || !IsWindowVisible(claude);
      } else if (wish == "restore") {
        if (small && claude != IntPtr.Zero) ShowWindow(claude, 7);
        if (before != IntPtr.Zero && IsWindow(before)) Front(before);
      } else if (wish.StartsWith("open ") && Link.IsMatch(wish.Substring(5))) {
        try { Process.Start(new ProcessStartInfo(wish.Substring(5)) { UseShellExecute = true }); } catch { }
      }
    }
  }
}
