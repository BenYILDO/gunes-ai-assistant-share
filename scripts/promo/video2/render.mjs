/**
 * Güneş 2. tanıtım videosu: sahne.html'i kare kare çekip ffmpeg ile sesle birleştirir (ek paket gerektirmez).
 *   node scripts/promo/video2/render.mjs <calismaKlasoru> still <sn> [sn ...]     → PNG kareler (tasarım kontrolü)
 *   node scripts/promo/video2/render.mjs <calismaKlasoru> video <cikis.mp4>      → tam video (ses: <calisma>/ses/*.mp3)
 * Ortam: FFMPEG (ffmpeg.exe yolu), EDGE (msedge.exe/chrome.exe yolu; varsayılan Edge), WORKERS (paralel sekme, varsayılan 3)
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const [work, mode, ...rest] = process.argv.slice(2);
if (!work || !['still', 'video'].includes(mode)) { console.error('Kullanım: render.mjs <calisma> still <sn...> | video <cikis.mp4>'); process.exit(1); }
const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const W = 1080, H = 1350, FPS = 30, LEAD = 0.45, TAIL = 0.55, LAST_TAIL = 1.6;

const ses = join(work, 'ses');
const ids = readdirSync(ses).filter((f) => /^s\d+\.json$/.test(f)).map((f) => f.replace('.json', '')).sort((a, b) => +a.slice(1) - +b.slice(1));
function sure(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '');
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

// ---- zaman çizelgesi
let t = 0;
const scenes = ids.map((id, i) => {
  const j = JSON.parse(readFileSync(join(ses, `${id}.json`), 'utf8'));
  const audio = sure(join(ses, `${id}.mp3`));
  const lead = i === 0 ? 0.7 : LEAD;
  const tail = i === ids.length - 1 ? LAST_TAIL : TAIL;
  const s = { id, text: j.text, alignment: j.alignment, estimated: !!j.estimated, audio, lead, start: t, dur: lead + audio + tail };
  t += s.dur;
  return s;
});
const timeline = { total: t, scenes };
mkdirSync(join(work, 'fonts'), { recursive: true });
for (const f of ['sora/files/sora-latin-wght-normal.woff2', 'sora/files/sora-latin-ext-wght-normal.woff2', 'inter/files/inter-latin-wght-normal.woff2', 'inter/files/inter-latin-ext-wght-normal.woff2'])
  copyFileSync(join(ROOT, 'node_modules/@fontsource-variable', f), join(work, 'fonts', f.split('/').pop()));
copyFileSync(join(HERE, 'sahne.html'), join(work, 'sahne.html'));
writeFileSync(join(work, 'timeline.js'), `window.TIMELINE=${JSON.stringify(timeline)};`);
console.log(`Toplam süre ${t.toFixed(1)} sn (${scenes.map((s) => `${s.id}:${s.dur.toFixed(1)}`).join(' ')})${scenes.some((s) => s.estimated) ? '  [tahmini hizalama]' : ''}`);

// ---- Edge (CDP)
const PORT = 9333 + Math.floor(Math.random() * 300);
const profile = join(work, 'edge-profile');
const edge = spawn(EDGE, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1', '--allow-file-access-from-files', '--disable-features=Translate', '--no-first-run', '--no-default-browser-check', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => edge.kill());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; } catch { await sleep(250); } }

class Page {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); const p = this.pending.get(d.id); if (p) { this.pending.delete(d.id); d.error ? p.rej(new Error(JSON.stringify(d.error))) : p.res(d.result); } }; }
  send(method, params = {}) { const id = ++this.id; return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js hata'); return r.result.value; }
}
async function openPage() {
  const tgt = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const p = new Page(ws);
  await p.send('Page.enable');
  await p.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await p.send('Page.navigate', { url: pathToFileURL(join(work, 'sahne.html')).href });
  await p.send('Page.bringToFront').catch(() => {}); // arka plan sekmelerinde görüntü çözme gecikmesin
  for (let i = 0; i < 120; i++) { if (await p.eval('window.READY===true').catch(() => false)) break; await sleep(250); }
  if (!(await p.eval('window.READY===true'))) throw new Error('sahne.html hazır olmadı');
  return p;
}
const withTimeout = (pr, ms) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error('zaman aşımı')), ms))]);
async function shot(p, sec, fmt) {
  // arka plan sekmeleri zaman zaman takılabiliyor: zaman aşımı + yeniden deneme
  for (let k = 0; ; k++) {
    try {
      await withTimeout(p.eval(`seek(${sec})`), 20000);
      await withTimeout(p.send('Page.bringToFront'), 5000).catch(() => {});
      const r = await withTimeout(p.send('Page.captureScreenshot', fmt === 'png' ? { format: 'png' } : { format: 'jpeg', quality: 90 }), 20000);
      return Buffer.from(r.data, 'base64');
    } catch (e) {
      if (k >= 4) throw e;
    }
  }
}

try {
  if (mode === 'still') {
    const p = await openPage();
    mkdirSync(join(work, 'still'), { recursive: true });
    for (const s of rest.map(Number)) { writeFileSync(join(work, 'still', `t${String(s).replace('.', '_')}.png`), await shot(p, s, 'png')); console.log('✓ still', s); }
  } else {
    const out = resolve(rest[0] || join(work, 'gunes-video2.mp4'));
    const frames = join(work, 'frames');
    mkdirSync(frames, { recursive: true });
    const n = Math.round(timeline.total * FPS);
    const workers = Number(process.env.WORKERS || 3);
    const pages = await Promise.all(Array.from({ length: workers }, openPage));
    let done = 0; const t0 = Date.now();
    await Promise.all(pages.map(async (p, w) => {
      for (let i = w; i < n; i += workers) {
        const f = join(frames, `f${String(i).padStart(5, '0')}.jpg`);
        if (!existsSync(f)) writeFileSync(f, await shot(p, i / FPS, 'jpeg'));
        if (++done % 150 === 0) console.log(`  ${done}/${n} kare (${((Date.now() - t0) / 1000).toFixed(0)} sn)`);
      }
    }));
    // ses: sahne anlatımları + hafif ambiyans
    const ins = []; const fl = [];
    scenes.forEach((s, i) => { ins.push('-i', join(ses, `${s.id}.mp3`)); fl.push(`[${i + 1}:a]adelay=${Math.round((s.start + s.lead) * 1000)}|${Math.round((s.start + s.lead) * 1000)},volume=1.0[v${i}]`); });
    const k = scenes.length;
    const pad = `aevalsrc=0.5*sin(2*PI*110*t)+0.35*sin(2*PI*164.81*t)+0.28*sin(2*PI*220*t)+0.2*sin(2*PI*277.18*t)*(0.6+0.4*sin(2*PI*0.08*t)):s=44100:d=${timeline.total.toFixed(2)}`;
    ins.push('-f', 'lavfi', '-i', pad);
    fl.push(`[${k + 1}:a]lowpass=f=700,volume=0.07,afade=t=in:d=2,afade=t=out:st=${(timeline.total - 3).toFixed(2)}:d=3[bed]`);
    fl.push(`${scenes.map((_, i) => `[v${i}]`).join('')}amix=inputs=${k}:normalize=0:duration=longest[vo]`);
    fl.push('[vo][bed]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.95[a]');
    const r = spawnSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(frames, 'f%05d.jpg'), ...ins, '-filter_complex', fl.join(';'), '-map', '0:v', '-map', '[a]', '-vf', 'scale=in_range=pc:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-color_range', 'tv', '-r', String(FPS), '-c:a', 'aac', '-b:a', '192k', '-t', timeline.total.toFixed(2), '-movflags', '+faststart', out], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('ffmpeg hatası');
    console.log('✓ video:', out);
  }
} finally {
  edge.kill();
}
process.exit(0);
