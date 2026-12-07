# Gunes: arama sirasinda sesi yerel olarak yakalar (ekran paylasimi/izin penceresi YOK).
#   - mic.raw     : mikrofonunuz (varsayilan "iletisim" mikrofonu; -Mic ile ad parcasi verilirse o cihaz)
#   - sys-N.raw   : hoparlor/kulaklik CIKISI (WASAPI loopback), her aktif cikis cihazi icin ayri dosya
# -NoSys: yuz yuze toplanti; yalnizca mikrofon (hoparlor/loopback yakalanmaz).
# Cikti: 16 kHz, 16 bit, tek kanal HAM PCM (basliksiz); sessiz anlar sifirla doldurulur, boylece zaman hizasi korunur.
# Canli komut: stdin'e "seg|<mikrofon adi>|<hoparlor adi>" yazilirsa yeni kayit parcasi baslar (dosyalar sN-mic-N.raw / sN-sys-N.raw).
# Cikti satirlari: DEV, DEVLIST (json), LVL|etiket|dB|ad (saniyede bir), SEG|n.
# Durdurma: stdin'e "q" yazin ya da stdin'i kapatin (Gunes sunucusu kapanirsa program kendiliginden biter).
# Yalnizca standart Windows bilesenlerini kullanir; hicbir sey indirmez, hicbir yere gondermez.
param([Parameter(Mandatory)][string]$Out, [string]$Mic = '', [int]$MaxSeconds = 14400, [switch]$NoSys)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class Ses {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint n);
    [PreserveSig] int Item(uint i, out IMMDevice dev);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore ps);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out int state);
  }
  [StructLayout(LayoutKind.Sequential)] struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit)] struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PROPERTYKEY k);
    [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT v);
    [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT v);
    [PreserveSig] int Commit();
  }
  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    [PreserveSig] int Initialize(int shareMode, int streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, ref Guid sessionGuid);
    [PreserveSig] int GetBufferSize(out uint n);
    [PreserveSig] int GetStreamLatency(out long l);
    [PreserveSig] int GetCurrentPadding(out uint p);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr fmt, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr fmt);
    [PreserveSig] int GetDevicePeriod(out long def, out long min);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr h);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
  }
  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devPos, out ulong qpc);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint n);
  }
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

  static volatile bool stop = false;
  static readonly object logLock = new object();
  static void Log(string s) { lock (logLock) { Console.Out.WriteLine(s); Console.Out.Flush(); } }

  static string FriendlyName(IMMDevice d) {
    try {
      IPropertyStore ps; if (d.OpenPropertyStore(0, out ps) != 0) return "?";
      PROPERTYKEY k = new PROPERTYKEY(); k.fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"); k.pid = 14;
      PROPVARIANT v; if (ps.GetValue(ref k, out v) != 0) return "?";
      string n = (v.vt == 31 && v.p != IntPtr.Zero) ? Marshal.PtrToStringUni(v.p) : "?";
      PropVariantClear(ref v); return n;
    } catch { return "?"; }
  }

  class Dev { public string Id; public string Name; }

  // Yalnizca kimlik ve ad doner (COM nesneleri iplikler arasinda gecmez: her iplik kendi nesnelerini olusturur)
  static List<Dev> Active(IMMDeviceEnumerator en, int flow) {
    var l = new List<Dev>();
    IMMDeviceCollection c; if (en.EnumAudioEndpoints(flow, 1, out c) != 0) return l;
    uint n; c.GetCount(out n);
    for (uint i = 0; i < n; i++) {
      IMMDevice d; if (c.Item(i, out d) != 0) continue;
      string id; d.GetId(out id);
      l.Add(new Dev { Id = id, Name = FriendlyName(d) });
    }
    return l;
  }

  // Dogrusal ornek donusturucu: kaynak hizi -> 16 kHz
  class Resampler {
    double step; double pos = 0; float prev = 0;
    public Resampler(int rate) { step = rate / 16000.0; }
    public void Process(float[] x, int n, List<short> o) {
      if (n == 0) return;
      while (true) {
        int i = (int)Math.Floor(pos);
        if (i + 1 >= n) break;
        float a = i < 0 ? prev : x[i]; float b = x[i + 1];
        float f = (float)(pos - i);
        float v = a + (b - a) * f;
        if (v > 1f) v = 1f; if (v < -1f) v = -1f;
        o.Add((short)(v * 32767f));
        pos += step;
      }
      pos -= n; prev = x[n - 1];
    }
  }

  // Her "segment" bir kayit parcasidir: cihaz degistirilince eskisi kapanir, yenisi baslar (ayri dosyalar, kendi saati).
  class WInfo { public string Kind; public string Name; public string Tag; public double SumSq; public long N; public object L = new object(); }
  class Seg {
    public int Idx; public Stopwatch Clock = new Stopwatch(); public volatile bool Stop;
    public string MicMatch = ""; public string SpkMatch = "";
    public Dictionary<string, bool> Seen = new Dictionary<string, bool>();
    public int MicIdx = 0; public int SysIdx = 0;
    public List<Thread> Threads = new List<Thread>();
    public List<WInfo> Infos = new List<WInfo>();
    public string Prefix { get { return Idx == 0 ? "" : "s" + Idx + "-"; } }
  }

  static void Worker(string tag, string devId, bool loopback, string path, Seg seg, WInfo wi) {
    FileStream fs = null; IAudioClient ac = null;
    try {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; if (en.GetDevice(devId, out dev) != 0) { Log("ERR|" + tag + "|GetDevice"); return; }
      Guid ic = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"); object o;
      if (dev.Activate(ref ic, 23, IntPtr.Zero, out o) != 0) { Log("ERR|" + tag + "|Activate"); return; }
      ac = (IAudioClient)o;
      IntPtr pf; if (ac.GetMixFormat(out pf) != 0) { Log("ERR|" + tag + "|GetMixFormat"); return; }
      int tagFmt = (ushort)Marshal.ReadInt16(pf, 0); int ch = (ushort)Marshal.ReadInt16(pf, 2); int rate = Marshal.ReadInt32(pf, 4); int bits = (ushort)Marshal.ReadInt16(pf, 14);
      bool isFloat = tagFmt == 3;
      if (tagFmt == 0xFFFE) isFloat = Marshal.ReadInt32(pf, 24) == 3;
      Guid g = Guid.Empty;
      int hr = ac.Initialize(0, loopback ? 0x00020000 : 0, 10000000L, 0, pf, ref g);
      if (hr != 0) { Log("ERR|" + tag + "|Initialize 0x" + hr.ToString("X")); return; }
      Guid icc = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"); object oc;
      if (ac.GetService(ref icc, out oc) != 0) { Log("ERR|" + tag + "|GetService"); return; }
      IAudioCaptureClient cap = (IAudioCaptureClient)oc;
      fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read);
      if (ac.Start() != 0) { Log("ERR|" + tag + "|Start"); return; }
      Log("OK|" + tag + "|" + rate + " Hz, " + ch + " kanal, " + bits + " bit" + (isFloat ? " float" : ""));
      var rs = new Resampler(rate); var outBuf = new List<short>(); long written = 0;
      float[] mono = new float[0];
      while (!stop && !seg.Stop) {
        uint next; cap.GetNextPacketSize(out next);
        while (next > 0) {
          IntPtr data; uint frames, flags; ulong dp, qpc;
          if (cap.GetBuffer(out data, out frames, out flags, out dp, out qpc) != 0) break;
          int n = (int)frames;
          if (mono.Length < n) mono = new float[n];
          if ((flags & 2) != 0) { for (int i = 0; i < n; i++) mono[i] = 0f; }   // AUDCLNT_BUFFERFLAGS_SILENT
          else {
            int bytesPer = bits / 8;
            for (int i = 0; i < n; i++) {
              float sum = 0f;
              for (int c = 0; c < ch; c++) {
                IntPtr p = IntPtr.Add(data, (i * ch + c) * bytesPer);
                float s;
                if (isFloat && bits == 32) { s = BitConverter.ToSingle(BitConverter.GetBytes(Marshal.ReadInt32(p)), 0); }
                else if (bits == 16) { s = Marshal.ReadInt16(p) / 32768f; }
                else if (bits == 32) { s = Marshal.ReadInt32(p) / 2147483648f; }
                else if (bits == 24) { int v = Marshal.ReadByte(p) | (Marshal.ReadByte(p, 1) << 8) | (Marshal.ReadByte(p, 2) << 16); if ((v & 0x800000) != 0) v |= unchecked((int)0xFF000000); s = v / 8388608f; }
                else s = 0f;
                sum += s;
              }
              mono[i] = sum / ch;
            }
          }
          { double ss = 0; for (int i = 0; i < n; i++) ss += mono[i] * mono[i]; lock (wi.L) { wi.SumSq += ss; wi.N += n; } }
          cap.ReleaseBuffer(frames);
          outBuf.Clear(); rs.Process(mono, n, outBuf);
          var bytes = new byte[outBuf.Count * 2];
          for (int i = 0; i < outBuf.Count; i++) { bytes[2 * i] = (byte)(outBuf[i] & 0xFF); bytes[2 * i + 1] = (byte)((outBuf[i] >> 8) & 0xFF); }
          fs.Write(bytes, 0, bytes.Length); written += outBuf.Count;
          cap.GetNextPacketSize(out next);
        }
        // Loopback'te cikis sessizken paket gelmez: duvar saatine gore sifirla doldur (zaman hizasi korunur)
        long target = (long)(seg.Clock.Elapsed.TotalSeconds * 16000.0);
        if (written < target - 800) { long pad = target - written; var z = new byte[pad * 2]; fs.Write(z, 0, z.Length); written += pad; }
        Thread.Sleep(15);
      }
      ac.Stop();
    } catch (Exception e) { Log("ERR|" + tag + "|" + e.GetType().Name + ": " + e.Message); }
    finally { if (fs != null) { fs.Flush(); fs.Dispose(); } }
  }

  static Seg cur;
  static List<Seg> allSegs = new List<Seg>();
  static bool pending = false; static string pendMic = ""; static string pendSpk = "";
  static readonly object pendLock = new object();
  static string lastList = "";

  static bool SkipMic(Dev d) {
    string nl = d.Name.ToLowerInvariant();
    return nl.Contains("stereo mix") || nl.Contains("stereo kar") || nl.Contains("what u hear") || nl.Contains("loopback");
  }
  static bool Has(string name, string match) { return name.IndexOf(match, StringComparison.OrdinalIgnoreCase) >= 0; }
  static string Esc(string s) { return s.Replace("\\", "/").Replace("\"", "'"); }

  static Seg NewSeg(string mic, string spk) {
    var seg = new Seg(); seg.Idx = allSegs.Count; seg.MicMatch = mic ?? ""; seg.SpkMatch = spk ?? "";
    seg.Clock.Start(); allSegs.Add(seg); return seg;
  }
  static void Spawn(Seg seg, Thread t) { t.IsBackground = true; seg.Threads.Add(t); t.Start(); }
  static void StartMic(Seg seg, Dev d, string outDir, string note) {
    string key = "i|" + d.Id; if (seg.Seen.ContainsKey(key)) return; seg.Seen[key] = true;
    int k = seg.MicIdx++; string id = d.Id; string tag = "mic-" + k;
    var wi = new WInfo(); wi.Kind = "mikrofon"; wi.Name = d.Name; wi.Tag = tag; seg.Infos.Add(wi);
    Log("DEV|mikrofon|" + d.Name + note);
    string path = Path.Combine(outDir, seg.Prefix + tag + ".raw");
    Spawn(seg, new Thread(() => Worker(tag, id, false, path, seg, wi)));
  }
  static void StartSys(Seg seg, Dev d, string outDir, string note) {
    string key = "o|" + d.Id; if (seg.Seen.ContainsKey(key)) return; seg.Seen[key] = true;
    int k = seg.SysIdx++; string id = d.Id; string tag = "sys-" + k;
    var wi = new WInfo(); wi.Kind = "cikis"; wi.Name = d.Name; wi.Tag = tag; seg.Infos.Add(wi);
    Log("DEV|cikis|" + d.Name + note);
    string path = Path.Combine(outDir, seg.Prefix + tag + ".raw");
    Spawn(seg, new Thread(() => Worker(tag, id, true, path, seg, wi)));
  }

  // Cihazlari tarar: liste degistiyse DEVLIST yazar; segmentin filtresine uyan YENI cihazlari baslatir.
  // Kulaklik (or. AirPods) arama baslayinca "Stereo" -> "Hands-Free" profiline gecer ve Windows'ta yeni bir cikis/mikrofon
  // cihazi etkinlesir; bu yuzden tarama kayit boyunca surer (zaman hizasi sifir dolgusuyla korunur).
  static void ScanDevices(Seg seg, IMMDeviceEnumerator en, string outDir, bool noSys, bool initial) {
    string note = initial ? "" : " (sonradan)";
    var ins = Active(en, 1); var outs = Active(en, 0);
    var sb = new StringBuilder("DEVLIST|{\"in\":[");
    for (int i = 0; i < ins.Count; i++) { if (i > 0) sb.Append(","); sb.Append("\"").Append(Esc(ins[i].Name)).Append("\""); }
    sb.Append("],\"out\":[");
    for (int i = 0; i < outs.Count; i++) { if (i > 0) sb.Append(","); sb.Append("\"").Append(Esc(outs[i].Name)).Append("\""); }
    sb.Append("]}");
    string lst = sb.ToString(); if (lst != lastList) { lastList = lst; Log(lst); }

    bool anyMic = false;
    if (seg.MicMatch.Length > 0) foreach (var d in ins) { if (Has(d.Name, seg.MicMatch)) { StartMic(seg, d, outDir, note); anyMic = true; } }
    if (seg.MicMatch.Length == 0 || (!anyMic && initial)) foreach (var d in ins) { if (!SkipMic(d)) StartMic(seg, d, outDir, note); }
    if (initial && seg.MicIdx == 0) {
      IMMDevice md;
      if (en.GetDefaultAudioEndpoint(1, 2, out md) != 0) en.GetDefaultAudioEndpoint(1, 0, out md);
      if (md != null) { string id; md.GetId(out id); StartMic(seg, new Dev { Id = id, Name = FriendlyName(md) }, outDir, note); }
    }
    if (!noSys) {
      bool anySpk = false;
      if (seg.SpkMatch.Length > 0) foreach (var d in outs) { if (Has(d.Name, seg.SpkMatch)) { StartSys(seg, d, outDir, note); anySpk = true; } }
      if (seg.SpkMatch.Length == 0 || (!anySpk && initial)) foreach (var d in outs) StartSys(seg, d, outDir, note);
    }
  }

  static void SwitchSeg(IMMDeviceEnumerator en, string outDir, bool noSys, string mic, string spk) {
    var old = cur; old.Stop = true;
    foreach (var t in old.Threads) t.Join(3000);
    var seg = NewSeg(mic, spk); cur = seg;
    ScanDevices(seg, en, outDir, noSys, true);
    Log("SEG|" + seg.Idx);
  }

  public static int Run(string outDir, string micMatch, int maxSeconds, bool noSys) {
    Directory.CreateDirectory(outDir);
    var en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
    var total = Stopwatch.StartNew();
    cur = NewSeg(micMatch, "");
    ScanDevices(cur, en, outDir, noSys, true);
    if (cur.MicIdx == 0) Log("ERR|mic|mikrofon cihazi yok");
    if (cur.SysIdx == 0 && !noSys) Log("ERR|sys|aktif cikis cihazi yok");

    // stdin: "q" = dur; "seg|<mikrofon adi parcasi>|<hoparlor adi parcasi>" = yeni kayit parcasi (bos = otomatik); kapanma = dur
    var rd = new Thread(() => {
      try {
        string l;
        while ((l = Console.In.ReadLine()) != null) {
          l = l.Trim();
          if (l.ToLower() == "q") break;
          if (l.StartsWith("seg|")) {
            var parts = l.Split('|');
            lock (pendLock) { pending = true; pendMic = parts.Length > 1 ? parts[1] : ""; pendSpk = parts.Length > 2 ? parts[2] : ""; }
          }
        }
      } catch { }
      stop = true;
    });
    rd.IsBackground = true; rd.Start();
    Log("READY");
    double nextScan = 2; double nextLvl = 1;
    while (!stop && total.Elapsed.TotalSeconds < maxSeconds) {
      Thread.Sleep(100);
      bool doSeg = false; string pm = ""; string ps = "";
      lock (pendLock) { if (pending) { pending = false; doSeg = true; pm = pendMic; ps = pendSpk; } }
      try {
        if (doSeg) SwitchSeg(en, outDir, noSys, pm, ps);
        double t = total.Elapsed.TotalSeconds;
        if (t >= nextLvl) {
          nextLvl = t + 1;
          foreach (var wi in cur.Infos.ToArray()) {
            double ss; long n; lock (wi.L) { ss = wi.SumSq; n = wi.N; wi.SumSq = 0; wi.N = 0; }
            double db = n > 0 ? 10.0 * Math.Log10(ss / n + 1e-12) : -120.0;
            if (db < -120.0) db = -120.0;
            Log("LVL|" + wi.Tag + "|" + db.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + "|" + wi.Name);
          }
        }
        if (t >= nextScan) { nextScan = t + 2; ScanDevices(cur, en, outDir, noSys, false); }
      } catch (Exception e) { Log("ERR|tara|" + e.GetType().Name + ": " + e.Message); }
    }
    stop = true;
    foreach (var sg in allSegs) foreach (var t in sg.Threads) t.Join(5000);
    Log("DONE|" + (int)total.Elapsed.TotalSeconds);
    return 0;
  }
}
'@
Add-Type -TypeDefinition $src -Language CSharp
exit ([Ses]::Run($Out, $Mic, $MaxSeconds, [bool]$NoSys))
