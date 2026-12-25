// Eyes and hands for the browser inside the Claude app on this PC. browser.mjs starts it while somebody looks.
// It works like remote support, but only on that one part of that one window: Windows draws a picture of it, gets mouse and key messages for
// it, and tells what is written there the way it does for screen readers. The real mouse stays where it is, and no other program is touched.
// It talks over stdin and stdout: one line of JSON for each wish, and one line of JSON for each answer, followed by "bytes" bytes of pictures.
// Written for the compiler that comes with Windows (C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Bag = System.Collections.Generic.Dictionary<string, object>;

public static class Browser {
  delegate bool Each(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct Box {
    public int L, T, R, B;
    public int W { get { return R - L; } }
    public int H { get { return B - T; } }
    public bool Has(int x, int y) { return x >= L && x < R && y >= T && y < B; }
    public bool Meets(Box o) { return L < o.R && o.L < R && T < o.B && o.T < B; }
  }
  [StructLayout(LayoutKind.Sequential)] struct Spot { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Idle { public uint size, time; }
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box r);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint what);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr answer);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref Spot p);
  [DllImport("user32.dll")] static extern IntPtr RealChildWindowFromPoint(IntPtr h, Spot p);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint how);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int how);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int what);
  [DllImport("user32.dll")] static extern void NotifyWinEvent(uint what, IntPtr h, int part, int child);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Idle i);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint f, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);

  /** Something the user should read. The word is explained in browser.mjs. */
  class Trouble : Exception { public Trouble(string word) : base(word) { } }

  // ---- Finding the window and the page in it

  /** What there is right now. `State`: ok, app (not running), locked, minimized, covered (Windows does not draw it), closed (no page). */
  class Scene {
    public string State = "app";
    public IntPtr Top, Page, Dialog; // A page that asks something with a window of its own. It waits until somebody answers.
    public Box Win, View;
    public List<KeyValuePair<IntPtr, Box>> Over = new List<KeyValuePair<IntPtr, Box>>(); // Lists and dialogs that lie over the page, topmost first.
  }

  static string Kind(IntPtr h) { var s = new StringBuilder(200); GetClassName(h, s, 200); return s.ToString(); }

  static readonly Dictionary<uint, bool> whose = new Dictionary<uint, bool>();
  static uint Owner(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
  static bool Ours(IntPtr h) {
    uint pid = Owner(h);
    bool yes;
    lock (whose) if (whose.TryGetValue(pid, out yes)) return yes;
    try { using (var p = Process.GetProcessById((int)pid)) yes = string.Equals(p.ProcessName, "claude", StringComparison.OrdinalIgnoreCase); } catch { return false; }
    lock (whose) whose[pid] = yes;
    return yes;
  }

  static List<KeyValuePair<IntPtr, Box>> Pages(IntPtr top) {
    var pages = new List<KeyValuePair<IntPtr, Box>>();
    EnumChildWindows(top, (h, l) => {
      Box r;
      if (IsWindowVisible(h) && Kind(h) == "Chrome_RenderWidgetHostHWND" && GetWindowRect(h, out r) && r.W > 0 && r.H > 0) pages.Add(new KeyValuePair<IntPtr, Box>(h, r));
      return true;
    }, IntPtr.Zero);
    // The app itself is the big one.
    pages.Sort((a, b) => ((long)b.Value.W * b.Value.H).CompareTo((long)a.Value.W * a.Value.H));
    return pages;
  }

  static Box good; // Where the page was when the address bar was right above it.
  static bool knows; // Whether the address bar was ever found.
  /**
   * While a menu of the app is open, it moves the page aside and shows a picture of it in its place. It also moves it aside when the browser
   * is closed. The address bar tells one from the other. Asking for it takes longer, so only when the page has moved.
   */
  static void Check(Scene s) {
    if (s.State != "ok" || s.View.Equals(good)) return;
    Bar b = null;
    // The app only tells about itself once somebody asks, so the first answer takes a moment.
    for (var w = Stopwatch.StartNew(); (b = FindBar(s)) == null && !knows && w.ElapsedMilliseconds < 2500;) Thread.Sleep(120);
    if (b == null) {
      // When the app looks different one day, a page at the right edge still works without its bar.
      if (knows || Math.Abs(s.Win.R - s.View.R) > 14) s.State = "closed"; else good = s.View;
      return;
    }
    knows = true;
    var r = Area(b.Strip);
    int left = (int)r.Left, top = (int)r.Bottom;
    Func<Box, bool> fits = v => Math.Abs(v.T - top) <= 12 && Math.Abs(v.L - left) <= 40;
    if (fits(s.View)) good = s.View;
    else if (good.W == s.View.W && good.H == s.View.H && fits(good)) s.View = good;
    else s.View = new Box { L = left - 2, T = top, R = left - 2 + s.View.W, B = top + s.View.H };
  }

  static Scene last = new Scene();
  static Scene Find() {
    var s = new Scene();
    var tops = new List<IntPtr>();
    EnumWindows((h, l) => {
      Box r;
      if (IsWindowVisible(h) && Kind(h) == "Chrome_WidgetWin_1" && Ours(h) && GetWindowRect(h, out r) && (IsIconic(h) || (r.W >= 500 && r.H >= 400))) tops.Add(h);
      return true;
    }, IntPtr.Zero);
    if (tops.Count == 0) return last = s;
    IntPtr desk = OpenInputDesktop(0, false, 1);
    if (desk == IntPtr.Zero) { s.State = "locked"; return last = s; }
    CloseDesktop(desk);
    var inside = tops.Select(t => Pages(t)).ToList();
    int at = Math.Max(0, inside.FindIndex(p => p.Count > 1));
    s.Top = tops[at];
    var pages = inside[at];
    if (IsIconic(s.Top)) { s.State = "minimized"; return last = s; }
    GetWindowRect(s.Top, out s.Win);
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || Kind(h) != "#32770" || Owner(h) != Owner(s.Top)) return true;
      s.Dialog = h; return false;
    }, IntPtr.Zero);
    if (pages.Count < 2) { s.State = pages.Count == 0 ? "covered" : "closed"; return last = s; }
    s.State = "ok";
    s.Page = pages[1].Key;
    s.View = pages[1].Value;
    try { Check(s); } catch (ElementNotAvailableException) { s.State = "closed"; }
    if (s.State != "ok") return last = s;
    EnumWindows((h, l) => {
      Box r;
      if (h != s.Top && IsWindowVisible(h) && Owner(h) == Owner(s.Top) && h != s.Dialog && GetWindow(h, 4) == s.Top && GetWindowRect(h, out r) && r.W > 4 && r.H > 4 && r.Meets(s.View)) s.Over.Add(new KeyValuePair<IntPtr, Box>(h, r));
      return true;
    }, IntPtr.Zero);
    return last = s;
  }

  // ---- The picture

  static Bitmap Print(IntPtr h, Box r) {
    var b = new Bitmap(r.W, r.H, PixelFormat.Format32bppRgb);
    using (var g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); try { PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); } }
    return b;
  }

  static Bitmap Picture(Scene s, int most) {
    double by = Math.Min(1, most / (double)s.View.W);
    var to = new Rectangle(0, 0, Math.Max(1, (int)Math.Round(s.View.W * by)), Math.Max(1, (int)Math.Round(s.View.H * by)));
    var pic = new Bitmap(to.Width, to.Height, PixelFormat.Format32bppRgb);
    using (var g = Graphics.FromImage(pic)) {
      g.PixelOffsetMode = PixelOffsetMode.Half;
      g.InterpolationMode = by < 1 ? InterpolationMode.HighQualityBilinear : InterpolationMode.NearestNeighbor;
      using (var all = Print(s.Top, s.Win)) g.DrawImage(all, to, new Rectangle(s.View.L - s.Win.L, s.View.T - s.Win.T, s.View.W, s.View.H), GraphicsUnit.Pixel);
      for (int i = s.Over.Count - 1; i >= 0; i--) {
        Box r = s.Over[i].Value;
        using (var one = Print(s.Over[i].Key, r)) g.DrawImage(one, new RectangleF((float)((r.L - s.View.L) * by), (float)((r.T - s.View.T) * by), (float)(r.W * by), (float)(r.H * by)), new RectangleF(0, 0, r.W, r.H), GraphicsUnit.Pixel);
      }
    }
    return pic;
  }

  static readonly ImageCodecInfo Jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
  static byte[] Pack(Bitmap pic, Rectangle part, long quality) {
    using (var p = new EncoderParameters(1))
    using (var out_ = new MemoryStream())
    using (var cut = pic.Clone(part, PixelFormat.Format24bppRgb)) {
      p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
      cut.Save(out_, Jpeg, p);
      return out_.ToArray();
    }
  }

  static byte[] Raw(Bitmap b) {
    var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
    try { var a = new byte[d.Stride * b.Height]; Marshal.Copy(d.Scan0, a, 0, a.Length); return a; } finally { b.UnlockBits(d); }
  }

  const int Tile = 16;
  static byte[] shown; // What the viewer has, as pixels.
  static Size shownSize;
  static bool[] rough; // Which tiles it has only in low quality.

  /** What has changed, as bands from top to bottom. Text that is typed changes one line, not the whole page. */
  static List<Rectangle> Bands(bool[] dirty, int cols, int rows, Size size) {
    var bands = new List<Rectangle>();
    int from = -1, end = 0, left = cols, right = 0;
    for (int y = 0; y <= rows; y++) {
      int l = cols, r = 0;
      if (y < rows) for (int x = 0; x < cols; x++) if (dirty[y * cols + x]) { l = Math.Min(l, x); r = x + 1; }
      if (r > 0) { if (from < 0) from = y; end = y + 1; left = Math.Min(left, l); right = Math.Max(right, r); }
      // Bands that lie close together become one, because every picture costs some extra.
      if (from >= 0 && (y == rows || y - end >= 3)) {
        bands.Add(Rectangle.Intersect(new Rectangle(left * Tile, from * Tile, (right - left) * Tile, (end - from) * Tile), new Rectangle(Point.Empty, size)));
        from = -1; left = cols; right = 0;
      }
    }
    if (bands.Count <= 5) return bands;
    return new List<Rectangle> { bands.Aggregate(Rectangle.Union) };
  }

  /**
   * Only what is new since the last time. When most of it is, it comes in low quality first, because then somebody scrolls and waits for it.
   * `all`: the viewer has nothing yet. `fine`: also send again what it only has in low quality. `apart`: one whole picture for someone else.
   */
  static void Look(Bag ask, Bag answer, List<byte[]> data) {
    Scene s = Find();
    answer["state"] = s.State;
    var idle = new Idle { size = 8 };
    GetLastInputInfo(ref idle);
    answer["idle"] = (int)(unchecked((uint)Environment.TickCount - idle.time) / 1000);
    answer["dialog"] = s.Dialog != IntPtr.Zero;
    if (s.State != "ok") { shown = null; return; }
    using (var pic = Picture(s, (int)Number(ask, "width", 1280))) {
      answer["w"] = pic.Width;
      answer["h"] = pic.Height;
      if (Flag(ask, "apart")) { data.Add(Pack(pic, new Rectangle(Point.Empty, pic.Size), 70)); return; }
      bool fine = Flag(ask, "fine");
      byte[] now = Raw(pic);
      int cols = (pic.Width + Tile - 1) / Tile, rows = (pic.Height + Tile - 1) / Tile, stride = pic.Width * 4;
      bool all = Flag(ask, "all") || shown == null || shownSize != pic.Size;
      if (all) rough = new bool[cols * rows];
      var dirty = new bool[cols * rows];
      int count = 0, fresh = 0;
      for (int ty = 0; ty < rows; ty++) for (int tx = 0; tx < cols; tx++) {
        int k = ty * cols + tx;
        bool other = all;
        int width = Math.Min(Tile, pic.Width - tx * Tile) * 4;
        for (int y = ty * Tile; !other && y < Math.Min(pic.Height, (ty + 1) * Tile); y++) {
          int at = y * stride + tx * Tile * 4;
          for (int x = 0; x < width; x++) if (now[at + x] != shown[at + x]) { other = true; break; }
        }
        if (other) fresh++;
        if (other || (fine && rough[k])) { dirty[k] = true; count++; }
      }
      bool low = fresh > cols * rows / 4;
      shown = now;
      shownSize = pic.Size;
      var parts = new List<object>();
      if (count > 0) {
        var bands = Bands(dirty, cols, rows, pic.Size);
        // A page full of photos can be several times as heavy as one with text.
        long[] tries = low ? new long[] { 42, 25 } : new long[] { 72, 55, 35, 20 };
        foreach (long quality in tries) {
          data.Clear();
          data.AddRange(bands.Select(r => Pack(pic, r, quality)));
          if (data.Sum(d => d.Length) < (low ? 120000 : 260000)) break;
        }
        for (int i = 0; i < bands.Count; i++) {
          Rectangle r = bands[i];
          parts.Add(new Bag { { "x", r.X }, { "y", r.Y }, { "w", r.Width }, { "h", r.Height }, { "bytes", data[i].Length } });
          for (int ty = r.Top / Tile; ty * Tile < r.Bottom; ty++) for (int tx = r.Left / Tile; tx * Tile < r.Right; tx++) rough[ty * cols + tx] = low;
        }
      }
      answer["parts"] = parts;
      answer["rough"] = rough.Any(k => k);
    }
  }

  // ---- Mouse and keys

  static IntPtr Pair(int x, int y) { return (IntPtr)unchecked((int)(((uint)(ushort)(short)y << 16) | (ushort)(short)x)); }

  /** The window that gets a click at this spot of the page, and the spot as it sees it. */
  static IntPtr Target(Scene s, ref Spot p) {
    IntPtr h = s.Top;
    foreach (var o in s.Over) if (o.Value.Has(p.X, p.Y)) {
      h = o.Key;
      for (;;) {
        Spot q = p; ScreenToClient(h, ref q);
        IntPtr child = RealChildWindowFromPoint(h, q);
        if (child == IntPtr.Zero || child == h) break;
        h = child;
      }
      break;
    }
    ScreenToClient(h, ref p);
    return h;
  }

  static Spot Place(Scene s, object x, object y) {
    double fx = Math.Max(0, Math.Min(1, Convert.ToDouble(x))), fy = Math.Max(0, Math.Min(1, Convert.ToDouble(y)));
    return new Spot { X = s.View.L + Math.Min(s.View.W - 1, (int)(fx * s.View.W)), Y = s.View.T + Math.Min(s.View.H - 1, (int)(fy * s.View.H)) };
  }

  static void Click(Scene s, Spot p, int times = 1, bool right = false) {
    IntPtr h = Target(s, ref p), l = Pair(p.X, p.Y);
    PostMessage(h, 0x200, IntPtr.Zero, l);
    for (int i = 0; i < times; i++) {
      PostMessage(h, right ? 0x204u : i % 2 == 1 ? 0x203u : 0x201u, (IntPtr)(right ? 2 : 1), l);
      PostMessage(h, right ? 0x205u : 0x202u, IntPtr.Zero, l);
    }
  }

  static readonly Dictionary<string, int> Keys = new Dictionary<string, int> {
    { "enter", 13 }, { "backspace", 8 }, { "tab", 9 }, { "escape", 27 }, { "space", 32 }, { "delete", 0x12E }, { "up", 0x126 }, { "down", 0x128 }, { "left", 0x125 }, { "right", 0x127 },
    { "home", 0x124 }, { "end", 0x123 }, { "pageup", 0x121 }, { "pagedown", 0x122 }, { "f5", 0x74 },
  };
  /**
   * A key takes all letters along that already wait behind it, so they would come before what the key does. This waits until the app has the
   * keys: it can only answer a call like this between two messages.
   */
  static int waiting;
  static void Drain(IntPtr h) {
    if (waiting == 0) return;
    IntPtr none;
    for (int i = 0; i < waiting * 3 + 4; i++) if (SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 2, 500, out none) == IntPtr.Zero) break;
    waiting = 0;
    Thread.Sleep(5);
  }
  static void Press(IntPtr h, string name, int times = 1) {
    int code;
    if (!Keys.TryGetValue(name, out code)) return;
    // Those from 0x100 on are the ones beside the letters, which Windows marks.
    uint key = (uint)(code & 0xFF), down = 1 | (MapVirtualKey(key, 0) << 16) | (code > 0xFF ? 1u << 24 : 0);
    for (int i = 0; i < Math.Min(times, 2000); i++) {
      PostMessage(h, 0x100, (IntPtr)key, (IntPtr)unchecked((int)down));
      PostMessage(h, 0x101, (IntPtr)key, (IntPtr)unchecked((int)(down | 0xC0000000)));
      waiting += 2;
    }
  }
  static void Type(IntPtr h, string text) {
    foreach (char c in text.Replace("\r\n", "\n")) {
      if (c == '\n') Press(h, "enter");
      else if (c == '\t') Press(h, "tab");
      else if (c >= ' ') {
        Drain(h);
        PostMessage(h, 0x102, (IntPtr)c, (IntPtr)1);
      }
    }
  }

  /** One after the other, exactly as they came. Places are parts of the page from 0 to 1, so the size of the picture does not matter. */
  static void Act(Bag ask) {
    Scene s = Find();
    foreach (object[] a in ((object[])ask["ops"]).Cast<object[]>()) {
      string what = (string)a[0];
      if (s.Top == IntPtr.Zero || s.State == "minimized") throw new Trouble(s.State);
      if (what == "text") { Type(s.Top, (string)a[1]); continue; }
      if (what == "key") { Press(s.Top, (string)a[1], a.Length > 2 ? Convert.ToInt32(a[2]) : 1); continue; }
      if (s.State != "ok") throw new Trouble(s.State);
      Spot p = Place(s, a[1], a[2]), q = p;
      if (what == "tap") Click(s, p);
      else if (what == "double") Click(s, p, 2);
      else if (what == "right") Click(s, p, 1, true);
      else if (what == "wheel") {
        // In parts of the page as well. A page scrolls as far as the finger moves.
        IntPtr h = Target(s, ref q);
        int dx = (int)(Convert.ToDouble(a[3]) * s.View.W), dy = (int)(Convert.ToDouble(a[4]) * s.View.H);
        if (dy != 0) PostMessage(h, 0x20A, Pair(0, Notches(dy)), Pair(p.X, p.Y));
        if (dx != 0) PostMessage(h, 0x20E, Pair(0, -Notches(dx)), Pair(p.X, p.Y));
      } else {
        IntPtr h = Target(s, ref q), l = Pair(q.X, q.Y);
        if (what == "press") { PostMessage(h, 0x200, IntPtr.Zero, l); PostMessage(h, 0x201, (IntPtr)1, l); }
        if (what == "move") PostMessage(h, 0x200, (IntPtr)1, l);
        if (what == "lift") PostMessage(h, 0x202, IntPtr.Zero, l);
      }
    }
  }
  static double scale = 1; // How many pixels of the screen one pixel of the page has.
  static int Notches(int pixels) { return Math.Max(-30000, Math.Min(30000, (int)Math.Round(pixels / scale * 1.2))); }

  /** Makes Windows draw it again. It does not take the keyboard away from whoever sits at the PC. */
  static void Raise() {
    Scene s = Find();
    if (s.Top == IntPtr.Zero) throw new Trouble(s.State);
    if (s.State == "minimized") ShowWindow(s.Top, 4);
    // Just "to the top" ends behind the window somebody works in. Above all others for a moment and then not any more ends in front of it.
    bool always = (GetWindowLong(s.Top, -20) & 8) != 0;
    SetWindowPos(s.Top, new IntPtr(-1), 0, 0, 0, 0, 0x13);
    if (!always) SetWindowPos(s.Top, new IntPtr(-2), 0, 0, 0, 0, 0x13);
    NotifyWinEvent(0xB, s.Top, 0, 0); // "Moved". The app looks again whether it can be seen only after such news, not when the order changes.
  }

  // ---- The bar above the page, as screen readers see it. Nothing here depends on the language of the app.

  class Bar { public AutomationElement Strip, Address, Back, Forward, Reload, Tabs, More; public IntPtr Top; }
  static Bar bar;
  static readonly AutomationProperty Type_ = AutomationElement.ControlTypeProperty;
  static AutomationElement[] All(AutomationElement from, params ControlType[] kinds) {
    Condition c = kinds.Length == 1 ? (Condition)new PropertyCondition(Type_, kinds[0]) : new OrCondition(kinds.Select(k => (Condition)new PropertyCondition(Type_, k)).ToArray());
    return from.FindAll(TreeScope.Descendants, c).Cast<AutomationElement>().ToArray();
  }
  static System.Windows.Rect Area(AutomationElement e) { return e.Current.BoundingRectangle; }
  static T Can<T>(AutomationElement e, AutomationPattern p) where T : class { object o; return e.TryGetCurrentPattern(p, out o) ? o as T : null; }

  static Bar FindBar(Scene s) {
    if (bar != null && bar.Top == s.Top) {
      try { if (!bar.Address.Current.IsOffscreen && Area(bar.Address).Width > 0) return bar; } catch (ElementNotAvailableException) { }
    }
    bar = null;
    if (s.Top == IntPtr.Zero) return null;
    var root = AutomationElement.FromHandle(s.Top);
    foreach (var strip in All(root, ControlType.ToolBar)) {
      var r = Area(strip);
      if (r.IsEmpty || r.Width < 150 || r.Top > s.Win.T + 160 || r.Bottom < s.Win.T) continue;
      var parts = All(strip, ControlType.ComboBox, ControlType.Edit, ControlType.Button);
      var address = parts.FirstOrDefault(e => e.Current.ControlType != ControlType.Button);
      if (address == null) continue;
      double left = Area(address).Left;
      var before = parts.Where(e => e.Current.ControlType == ControlType.Button && Area(e).Right <= left + 2).OrderBy(e => Area(e).Left).ToArray();
      if (before.Length < 3) continue;
      var tabs = All(root, ControlType.Tab).FirstOrDefault(t => { var a = Area(t); return !a.IsEmpty && a.Bottom <= r.Top + 8 && a.Left >= r.Left - 30; });
      var after = parts.Where(e => e.Current.ControlType == ControlType.Button && Area(e).Left > left).OrderBy(e => Area(e).Left).LastOrDefault();
      return bar = new Bar { Top = s.Top, Strip = strip, Address = address, Back = before[0], Forward = before[1], Reload = before[2], Tabs = tabs, More = after };
    }
    return null;
  }
  static Bar NeedBar(int patience = 2500) {
    for (var w = Stopwatch.StartNew(); ; Thread.Sleep(150)) {
      Bar b = FindBar(Find());
      if (b != null) return b;
      if (w.ElapsedMilliseconds > patience) throw new Trouble("closed");
    }
  }

  static AutomationElement[] TabsOf(Bar b) { return b.Tabs == null ? new AutomationElement[0] : All(b.Tabs, ControlType.TabItem).OrderBy(t => Area(t).Left).ToArray(); }
  static string AddressOf(Bar b) { var v = Can<ValuePattern>(b.Address, ValuePattern.Pattern); return v == null ? "" : v.Current.Value ?? ""; }

  /** Whether the user can type now. Then the phone shows its keyboard. */
  static bool Debug = Environment.GetEnvironmentVariable("CC_DEBUG") != null;
  static Bag Field(Scene s) {
    if (s.Page == IntPtr.Zero) return null;
    var e = AutomationElement.FromHandle(s.Page).FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.HasKeyboardFocusProperty, true));
    if (e == null) return null;
    if (Debug) Console.Error.WriteLine("focus " + e.Current.ControlType.ProgrammaticName + " " + e.Current.Name + " " + Area(e) + " view " + s.View.L + "," + s.View.T + " value " + (Can<ValuePattern>(e, ValuePattern.Pattern) != null));
    var r = Area(e);
    if (r.IsEmpty || !new Box { L = (int)r.Left, T = (int)r.Top, R = (int)r.Right, B = (int)r.Bottom }.Meets(s.View)) return null;
    var kind = e.Current.ControlType;
    var v = Can<ValuePattern>(e, ValuePattern.Pattern);
    bool writes = v != null && !v.Current.IsReadOnly && (kind == ControlType.Edit || kind == ControlType.ComboBox || kind == ControlType.Document || kind == ControlType.Spinner);
    // A list to pick from is a combo box as well, but nobody writes in it.
    if (kind == ControlType.ComboBox && Can<TextPattern>(e, TextPattern.Pattern) == null) writes = false;
    return writes ? new Bag { { "secret", e.Current.IsPassword } } : null;
  }

  static void Tell(Bag answer) {
    Scene s = Find();
    answer["state"] = s.State;
    if (s.State == "app" || s.State == "locked" || s.State == "minimized") return;
    if (s.Dialog != IntPtr.Zero) answer["dialog"] = Question(s.Dialog);
    Bar b = FindBar(s);
    if (b == null) return;
    // A new tab has a bar but no page yet.
    if (s.State == "closed") answer["state"] = "blank";
    var tabs = new List<object>();
    foreach (var t in TabsOf(b)) {
      var on = Can<SelectionItemPattern>(t, SelectionItemPattern.Pattern);
      tabs.Add(new Bag { { "name", Cut(t.Current.Name, 80) }, { "on", on != null && on.Current.IsSelected } });
    }
    answer["tabs"] = tabs;
    answer["url"] = Cut(AddressOf(b), 1000);
    answer["back"] = b.Back.Current.IsEnabled;
    answer["forward"] = b.Forward.Current.IsEnabled;
    answer["field"] = Field(s);
  }
  /** What a page or the app asks. Windows to pick a file have far more buttons. From the phone those can only be closed. */
  static AutomationElement[] Choices(IntPtr h) {
    var buttons = All(AutomationElement.FromHandle(h), ControlType.Button).Where(e => { var r = Area(e); return !r.IsEmpty && e.Current.Name != "" && e.Current.AutomationId != "Close"; }).OrderBy(e => Area(e).Left).ToArray();
    return buttons.Length > 4 ? new AutomationElement[0] : buttons;
  }
  static Bag Question(IntPtr h) {
    var e = AutomationElement.FromHandle(h);
    var buttons = Choices(h).Select(b => (object)Cut(b.Current.Name.Replace("&", ""), 40)).ToArray();
    string text = buttons.Length == 0 ? "" : string.Join("\n", All(e, ControlType.Text).Select(t => t.Current.Name).Where(t => t != ""));
    return new Bag { { "title", Cut(e.Current.Name, 200) }, { "text", Cut(text, 1500) }, { "buttons", buttons } };
  }
  static void Reply(int n) {
    IntPtr h = Find().Dialog;
    if (h == IntPtr.Zero) return;
    var buttons = Choices(h);
    if (n >= 0 && n < buttons.Length) Push(buttons[n]);
    else PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
  }
  static string Cut(string s, int most) { s = s ?? ""; return s.Length > most ? s.Substring(0, most) : s; }

  static void Push(AutomationElement e) {
    var i = Can<InvokePattern>(e, InvokePattern.Pattern);
    if (i != null) { i.Invoke(); return; }
    var x = Can<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern);
    if (x != null && x.Current.ExpandCollapseState != ExpandCollapseState.Expanded) x.Expand();
  }

  /** The menu behind the plus has one entry for the browser. It is called that in every language. */
  static void NewTab(AutomationElement root, AutomationElement plus) {
    Push(plus);
    for (int i = 0; i < 20; i++) {
      Thread.Sleep(100);
      var entry = All(root, ControlType.MenuItem).FirstOrDefault(m => m.Current.Name.StartsWith("Browser", StringComparison.OrdinalIgnoreCase));
      if (entry != null) { Push(entry); return; }
    }
    Press(last.Top, "escape");
    throw new Trouble("stuck");
  }
  static AutomationElement Plus(AutomationElement root, double left, double right, double top) {
    // It is the button right after the last tab, and it opens a menu.
    return All(root, ControlType.Button).Where(e => { var r = Area(e); return !r.IsEmpty && r.Top < top + 50 && r.Top >= top && r.Left >= left && r.Right <= right && Can<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern) != null; }).OrderBy(e => Area(e).Left).FirstOrDefault();
  }

  static IntPtr sparse;
  static int few;
  /** Opens the area at the side of the app that has the browser. */
  static void Open() {
    Scene s = Find();
    if (s.State == "minimized" || s.State == "covered") { Raise(); Thread.Sleep(400); s = Find(); }
    if (s.State != "ok" && s.State != "closed") throw new Trouble(s.State);
    var root = AutomationElement.FromHandle(s.Top);
    AutomationElement side = null;
    for (int i = 0; i < 15 && side == null; i++) {
      if (FindBar(s) != null) return;
      // The button for it is the last one before those that close the window.
      double edge = s.Win.R - 137 * scale;
      side = All(root, ControlType.Button).Where(e => { var r = Area(e); return !r.IsEmpty && r.Top < s.Win.T + 60 * scale && r.Top >= s.Win.T && r.Right <= edge + 12 && r.Left > edge - 90 * scale && Can<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern) != null; }).OrderByDescending(e => Area(e).Left).FirstOrDefault();
      if (side == null) Thread.Sleep(150);
    }
    if (side == null) throw new Trouble("nochat");
    var x = Can<ExpandCollapsePattern>(side, ExpandCollapsePattern.Pattern);
    if (x.Current.ExpandCollapseState != ExpandCollapseState.Expanded) x.Expand();
    for (int i = 0; i < 8; i++) { Thread.Sleep(150); if (FindBar(Find()) != null) return; }
    // It is open, but shows something else.
    var tabs = All(root, ControlType.Tab).Where(t => { var r = Area(t); return !r.IsEmpty && r.Top < s.Win.T + 60 * scale; }).OrderByDescending(t => Area(t).Left).FirstOrDefault();
    if (tabs == null) throw new Trouble("nochat");
    var plus = Plus(root, Area(tabs).Right - 60 * scale, s.Win.R, s.Win.T);
    if (plus == null) throw new Trouble("stuck");
    NewTab(root, plus);
    NeedBar();
  }

  static void Steer(Bag ask) {
    string what = (string)ask["what"];
    if (what == "raise") { Raise(); return; }
    if (what == "open") { Open(); return; }
    if (what == "reply") { Reply((int)Number(ask, "n", -1)); return; }
    Bar b = NeedBar();
    var root = AutomationElement.FromHandle(b.Top);
    if (what == "back") Push(b.Back);
    else if (what == "forward") Push(b.Forward);
    else if (what == "reload") Push(b.Reload);
    else if (what == "new") { var t = Area(b.Tabs); NewTab(root, Plus(root, t.Right - 60 * scale, t.Right + 80 * scale, last.Win.T)); }
    else if (what == "tab" || what == "close") {
      var tabs = TabsOf(b);
      int n = (int)Number(ask, "n", -1);
      if (n < 0 || n >= tabs.Length) throw new Trouble("gone");
      var pick = Can<SelectionItemPattern>(tabs[n], SelectionItemPattern.Pattern);
      if (!pick.Current.IsSelected) { pick.Select(); Thread.Sleep(250); }
      if (what == "tab") return;
      var r = Area(TabsOf(b)[n]);
      var x = All(root, ControlType.Button).FirstOrDefault(e => { var a = Area(e); return !a.IsEmpty && a.Width < 40 * scale && a.Left > r.Left + r.Width / 2 && a.Right <= r.Right + 4 && a.Top >= r.Top && a.Bottom <= r.Bottom; });
      if (x == null) throw new Trouble("stuck");
      Push(x);
    } else if (what == "go") {
      var a = Area(b.Address);
      // A click into the address marks all of it, like in every browser.
      IntPtr l = Pair(0, 0);
      Spot p = new Spot { X = (int)(a.Left + a.Width / 2), Y = (int)(a.Top + a.Height / 2) };
      ScreenToClient(b.Top, ref p);
      l = Pair(p.X, p.Y);
      PostMessage(b.Top, 0x200, IntPtr.Zero, l); PostMessage(b.Top, 0x201, (IntPtr)1, l); PostMessage(b.Top, 0x202, IntPtr.Zero, l);
      Thread.Sleep(200);
      Type(b.Top, (string)ask["url"]);
      Thread.Sleep(120);
      Press(b.Top, "enter");
    }
  }

  // ---- What is written on the page, for Claude

  static AutomationElement[] listed = new AutomationElement[0]; // What the numbers of the last answer mean.
  static readonly Dictionary<ControlType, string> Names = new Dictionary<ControlType, string> {
    { ControlType.Hyperlink, "link" }, { ControlType.Button, "button" }, { ControlType.Edit, "field" }, { ControlType.ComboBox, "select" }, { ControlType.CheckBox, "checkbox" },
    { ControlType.RadioButton, "radio" }, { ControlType.TabItem, "tab" }, { ControlType.MenuItem, "menu item" }, { ControlType.ListItem, "" }, { ControlType.Slider, "slider" }, { ControlType.Spinner, "field" },
  };
  static void Read(Bag ask, Bag answer) {
    Scene s = Find();
    answer["state"] = s.State;
    if (s.State != "ok") return;
    bool whole = Flag(ask, "whole");
    var want = new CacheRequest();
    foreach (var p in new[] { AutomationElement.NameProperty, Type_, AutomationElement.BoundingRectangleProperty, AutomationElement.IsPasswordProperty, AutomationElement.IsEnabledProperty, ValuePattern.ValueProperty, AutomationElement.IsKeyboardFocusableProperty, TogglePattern.ToggleStateProperty }) want.Add(p);
    AutomationElementCollection found = null;
    // A page tells nothing at first when nobody has asked it before. But some have hardly anything to tell, and those need no wait each time.
    for (int i = 0, same = 0, count = -1; i < 12; i++) {
      using (want.Activate()) found = AutomationElement.FromHandle(s.Page).FindAll(TreeScope.Descendants, Automation.ControlViewCondition);
      same = found.Count == count ? same + 1 : 0;
      count = found.Count;
      if (count > 3 || (count > 1 && (same > 1 || (s.Page == sparse && count == few)))) break;
      Thread.Sleep(150);
    }
    sparse = s.Page;
    few = found.Count;
    var text = new StringBuilder();
    var numbers = new List<AutomationElement>();
    string before = "";
    int most = (int)Number(ask, "most", 12000);
    bool cut = false;
    foreach (AutomationElement e in found) {
      if (text.Length > most) { cut = true; break; }
      var r = e.Cached.BoundingRectangle;
      if (r.IsEmpty || r.Width < 1 || r.Height < 1) continue;
      if (!whole && (r.Bottom < s.View.T || r.Top > s.View.B || r.Right < s.View.L || r.Left > s.View.R)) continue;
      string kind, name = (e.Cached.Name ?? "").Trim();
      var type = e.Cached.ControlType;
      if (type == ControlType.Text || type == ControlType.Image || type == ControlType.Header || type == ControlType.HeaderItem) {
        // The words of a link are its own text again.
        if (name.Length == 0 || name == before) continue;
        text.Append(type == ControlType.Image ? "(picture) " + Cut(name, 200) : name).Append('\n');
        continue;
      }
      if (!Names.TryGetValue(type, out kind) || kind == "") continue;
      if (type == ControlType.ListItem && !e.Cached.IsKeyboardFocusable) continue;
      numbers.Add(e);
      text.Append('[').Append(numbers.Count).Append("] ").Append(kind).Append(" \"").Append(Cut(name, 200)).Append('"');
      object value = e.GetCachedPropertyValue(ValuePattern.ValueProperty), ticked = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty);
      if ((type == ControlType.Edit || type == ControlType.ComboBox || type == ControlType.Spinner) && value is string && (string)value != "") text.Append(e.Cached.IsPassword ? " (filled in)" : " = \"" + Cut((string)value, 300) + "\"");
      if (type == ControlType.CheckBox && ticked is ToggleState && (ToggleState)ticked == ToggleState.On) text.Append(" (on)");
      if (!e.Cached.IsEnabled) text.Append(" (disabled)");
      text.Append('\n');
      before = name;
    }
    listed = numbers.ToArray();
    answer["text"] = text.ToString();
    answer["cut"] = cut;
  }

  /** Clicks something that Read has numbered. */
  static void Pick(Bag ask) {
    int n = (int)Number(ask, "n", 0);
    if (n < 1 || n > listed.Length) throw new Trouble("gone");
    try {
      Scene s = Find();
      if (s.State != "ok") throw new Trouble(s.State);
      var e = listed[n - 1];
      var r = Area(e);
      if (r.IsEmpty || r.Top + r.Height / 2 < s.View.T || r.Top + r.Height / 2 > s.View.B) {
        var into = Can<ScrollItemPattern>(e, ScrollItemPattern.Pattern);
        if (into != null) { into.ScrollIntoView(); Thread.Sleep(350); }
        r = Area(e);
      }
      var p = new Spot { X = (int)(r.Left + Math.Min(r.Width / 2, 400)), Y = (int)(r.Top + r.Height / 2) };
      if (r.IsEmpty || !s.View.Has(p.X, p.Y)) throw new Trouble("gone");
      Click(s, p);
      if (Flag(ask, "clear")) {
        Thread.Sleep(150);
        var v = Can<ValuePattern>(e, ValuePattern.Pattern);
        int length = v == null || e.Current.IsPassword ? 200 : (v.Current.Value ?? "").Length;
        Press(s.Top, "end");
        Press(s.Top, "backspace", length);
        Press(s.Top, "delete", length);
      }
    } catch (ElementNotAvailableException) { throw new Trouble("gone"); }
  }

  // ---- Talking to browser.mjs

  static long Number(Bag b, string name, long or) { object v; return b.TryGetValue(name, out v) && v != null ? Convert.ToInt64(v) : or; }
  static bool Flag(Bag b, string name) { object v; return b.TryGetValue(name, out v) && v is bool && (bool)v; }

  static readonly Stream Out = Console.OpenStandardOutput();
  static readonly object pen = new object();
  static void Do(Bag ask) {
    var answer = new Bag { { "id", ask["id"] } };
    var data = new List<byte[]>();
    try {
      switch ((string)ask["do"]) {
        case "look": Look(ask, answer, data); break;
        case "act": Act(ask); break;
        case "tell": Tell(answer); break;
        case "steer": Steer(ask); break;
        case "read": Read(ask, answer); break;
        case "pick": Pick(ask); break;
      }
    } catch (Trouble t) { answer["trouble"] = t.Message; } catch (Exception e) { answer["trouble"] = "error"; answer["why"] = Cut(e.GetType().Name + " " + e.Message, 300); }
    answer["bytes"] = data.Sum(d => d.Length);
    lock (pen) {
      var line = Encoding.UTF8.GetBytes(new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Serialize(answer) + "\n");
      Out.Write(line, 0, line.Length);
      foreach (var d in data) Out.Write(d, 0, d.Length);
      Out.Flush();
    }
  }

  public static void Run() {
    SetProcessDpiAwarenessContext((IntPtr)(-4));
    using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = Math.Max(1, g.DpiX / 96.0);
    // What screen readers see can take a while. Pictures, clicks and keys must not wait for that.
    var slow = new Queue<Bag>();
    var worker = new Thread(() => {
      for (;;) {
        Bag next;
        lock (slow) { while (slow.Count == 0) Monitor.Wait(slow); next = slow.Dequeue(); }
        Do(next);
      }
    }) { IsBackground = true };
    worker.SetApartmentState(ApartmentState.MTA);
    worker.Start();
    var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    using (var In = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false))) {
      string line;
      while ((line = In.ReadLine()) != null) {
        Bag ask;
        try { ask = json.DeserializeObject(line) as Bag; } catch { continue; }
        if (ask == null || !ask.ContainsKey("id")) continue;
        if ((string)ask["do"] == "look" || (string)ask["do"] == "act") Do(ask);
        else lock (slow) { slow.Enqueue(ask); Monitor.Pulse(slow); }
      }
    }
  }
}
