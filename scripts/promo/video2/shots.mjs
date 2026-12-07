/**
 * Tanıtım videosu için GERÇEK Güneş ekran görüntüleri (sahte verili, geçici veri klasöründeki sunucudan).
 *   node scripts/promo/video2/shots.mjs <cikisKlasoru> <port> [adim ...]
 * Önce seed.mts ile örnek veri yüklenmiş ve sunucu o port'ta çalışıyor olmalı. Ek paket gerekmez (Edge + CDP).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [out, port, ...only] = process.argv.slice(2);
if (!out || !port) { console.error('Kullanım: shots.mjs <cikis> <port> [adim...]'); process.exit(1); }
mkdirSync(out, { recursive: true });
const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const W = Number(process.env.SHOT_W || 1240), H = Number(process.env.SHOT_H || 930), DPR = Number(process.env.SHOT_DPR || 2);
const DP = 9500 + Math.floor(Math.random() * 300);
const edge = spawn(EDGE, [`--remote-debugging-port=${DP}`, `--user-data-dir=${join(out, 'edge-profile')}`, '--headless=new', '--hide-scrollbars', '--no-first-run', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
process.on('exit', () => edge.kill());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${DP}/json/version`); break; } catch { await sleep(250); } }
const tgt = await (await fetch(`http://127.0.0.1:${DP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pend = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); const p = pend.get(d.id); if (p) { pend.delete(d.id); d.error ? p.rej(new Error(JSON.stringify(d.error))) : p.res(d.result); } };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js hata'); return r.result.value; };
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: DPR, mobile: false });
const go = async (url) => { await send('Page.navigate', { url }); await sleep(2500); };
/** görünen metne göre tıkla (tam eşleşme, en küçük öğe) */
const click = async (text, sel = 'button,[role=tab],a,div,span,label') => {
  const ok = await ev(`(()=>{const t=${JSON.stringify(text)};const els=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.offsetParent!==null&&(e.innerText||'').trim().replace(/\\s+/g,' ')===t);els.sort((a,b)=>a.innerText.length-b.innerText.length);const e=els[0];if(!e)return false;e.scrollIntoView({block:'center'});e.click();return true;})()`);
  if (!ok) console.warn('  ! tıklanamadı:', text);
  await sleep(900);
  return ok;
};
const esc = async () => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(600); };
const shot = async (name, clip) => {
  const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  writeFileSync(join(out, `${name}.png`), Buffer.from(r.data, 'base64'));
  console.log('✓', name);
};
const texts = () => ev(`[...document.querySelectorAll('button,[role=tab]')].filter(e=>e.offsetParent!==null).map(e=>(e.innerText||e.getAttribute('aria-label')||'').trim().replace(/\\n/g,' ')).filter(Boolean).slice(0,80)`);

const want = (n) => !only.length || only.includes(n);
const dismiss = async () => { for (let i = 0; i < 4; i++) { if (!(await click('Sonra'))) break; } };
const rectOf = (js) => ev(`(()=>{const e=(${js})();if(!e)return null;const r=e.getBoundingClientRect();return {x:Math.floor(r.x),y:Math.floor(r.y),width:Math.ceil(r.width),height:Math.ceil(r.height)};})()`);
const shotRect = async (name, r, pad = 12) => shot(name, r ? { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + pad * 2, height: r.height + pad * 2 } : undefined);
const modalEl = `()=>{let e=[...document.querySelectorAll('button')].find(b=>(b.innerText||'').includes('Toplantıyı sil'));while(e&&!(e.getBoundingClientRect().width>600&&e.getBoundingClientRect().height>350))e=e.parentElement;return e;}`;
try {
  await go(`http://127.0.0.1:${port}/?intro=0&phase=night`);
  await ev(`localStorage.setItem('gunes.settings',JSON.stringify({autoVoice:false,introMode:'off',petScale:0.8,quietOn:false,inPersonAnnounce:false}));location.reload();1`);
  await sleep(3500);
  // evcil hayvan açık olsun (sahte veri)
  await ev(`fetch('/api/pet/enable',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({on:true})}).then(r=>r.status)`);
  await ev(`location.reload();1`); await sleep(3500);

  if (want('bugun')) { await click('Bugün'); await sleep(1800); await shot('bugun'); }
  await dismiss();
  if (want('pano')) { await click('Pano'); await sleep(3500); await shot('pano'); }
  if (want('toplantilar')) {
    await click('Toplantılar'); await sleep(1500);
    await click('Yüz yüze'); await sleep(800); await shot('yuzyuze');
    await click('Çevrimiçi / arama'); await sleep(500);
    await ev(`(()=>{const el=[...document.querySelectorAll('div')].find(e=>(e.innerText||'').trim()==='Haftalık operasyon toplantısı');el?.scrollIntoView({block:'center'});1})()`);
    await sleep(800); await shot('liste');
  }
  if (want('detay')) {
    await click('Toplantılar'); await sleep(1200);
    await click('Haftalık operasyon toplantısı'); await sleep(1800);
    await shotRect('detay-1', await rectOf(modalEl));
    await ev(`(()=>{const i=[...document.querySelectorAll('input')].find(x=>/adı yazın/.test(x.placeholder));if(!i)return 0;const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'Kaan Arslan');i.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`);
    await sleep(500); await shotRect('detay-1b', await rectOf(modalEl));
    await click('2 Özet ve kararlar'); await sleep(900); await shotRect('detay-2', await rectOf(modalEl));
    await click('3 Öneriler'); await sleep(900); await shotRect('detay-3', await rectOf(modalEl));
  }
  if (want('sohbet')) {
    await esc();
    await click("Güneş'e yaz"); await sleep(1500);
    await ev(`(()=>{const b=[...document.querySelectorAll('button')].filter(x=>(x.innerText||'').trim()==='Geçmiş');b[b.length-1]?.click();1})()`);
    await sleep(900);
    await click('Toplantı incelemesi'); await sleep(1200);
    await shot('sohbet-1');
    await ev(`(()=>{const x=[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Kapat');x?.click();1})()`); await sleep(500);
  }
  if (want('pet')) {
    await ev(`(()=>{const x=[...document.querySelectorAll('button')].find(b=>/^[0-9]+$/.test((b.innerText||'').trim())&&b.querySelector('svg')&&(b.innerText||'').trim().length>=2&&Number((b.innerText||'').trim())>100);x?.click();return !!x})()`);
    await sleep(1500); await shot('pet');
    await esc();
  }
  if (want('ayar')) {
    await ev(`(()=>{const x=[...document.querySelectorAll('button')].find(b=>/ayar/i.test(b.getAttribute('aria-label')||b.title||''));x?.click();1})()`);
    await sleep(1200);
    await ev(`(()=>{const e=[...document.querySelectorAll('*')].find(e=>e.children.length===0&&(e.textContent||'').trim().toLowerCase().startsWith('yüz yüze toplantı')&&e.offsetParent);e?.scrollIntoView({block:'center'});1})()`);
    await sleep(600);
    // sesli duyuru anahtarını aç (gösterim için): duyuru metni de görünsün
    await ev(`(()=>{const r=[...document.querySelectorAll('div')].find(e=>(e.innerText||'').trim().startsWith('Başlamadan önce sesli duyuru')&&e.querySelector('button'));r?.querySelector('button')?.click();1})()`);
    await sleep(700); await shot('ayar');
  }
} finally { edge.kill(); }
process.exit(0);
