import './env.js';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { getStore } from '../src/store/index.js';
import { hookApp, keyOk, type ScanRunner } from '../src/hook.js';

const KEY = 'k'.repeat(32);
const store = getStore();
let calls = 0;
let release: () => void = () => undefined;
let gate: Promise<void> = Promise.resolve();
/** Sahte tarama: bir kart açar ve (gate açılana dek) bekler. Gerçek Claude çağrılmaz. */
const run: ScanRunner = async () => {
  calls++;
  await gate;
  await store.createCard({ title: 'Hook testi kartı', priority: 'critical', status: 'inbox' });
  return { status: 'ok', message: 'Tamamlandı' };
};

let server: ReturnType<ReturnType<typeof hookApp>['listen']>;
let base = '';
before(async () => {
  await new Promise<void>((ok) => {
    server = hookApp({ key: KEY, store, run, publicUrl: 'https://gunes.test' }).listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      ok();
    });
  });
});
after(() => server?.close());

const h = { 'x-api-key': KEY, 'Content-Type': 'application/json' };
const scan = (body: unknown = {}, q = '') => fetch(`${base}/hook/scan${q}`, { method: 'POST', headers: h, body: JSON.stringify(body) });

test('anahtar: kısa/boş/yanlış reddedilir, doğru geçer', () => {
  assert.equal(keyOk(KEY, KEY), true);
  assert.equal(keyOk('yanlis', KEY), false);
  assert.equal(keyOk(undefined, KEY), false);
  assert.equal(keyOk('kisa', 'kisa'), false, '24 karakterden kısa anahtar hiç kabul edilmez');
});

test('anahtarsız ve yanlış anahtarlı istek 401; Bearer kabul edilir', async () => {
  assert.equal((await fetch(`${base}/hook/scan`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${base}/hook/scan`, { method: 'POST', headers: { 'x-api-key': 'x'.repeat(32) } })).status, 401);
  gate = Promise.resolve();
  const r = await fetch(`${base}/hook/scan?wait=5`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` } });
  assert.equal(r.status, 200);
});

test('yalnızca /hook/scan var: /api ve diğer yollar dışarı açılmaz', async () => {
  for (const p of ['/api/status', '/api/chat', '/', '/hook/other']) assert.equal((await fetch(base + p, { headers: h })).status, 404, p);
});

test('hızlı biten tarama: 200 + sonuç aynı yanıtta', async () => {
  gate = Promise.resolve();
  const r = await scan({}, '?wait=5');
  assert.equal(r.status, 200);
  const j = (await r.json()) as { status: string; cardsCreated: { title: string }[]; urgent: { title: string }[] };
  assert.equal(j.status, 'ok');
  assert.ok(j.cardsCreated.some((c) => c.title === 'Hook testi kartı'));
  assert.ok(j.urgent.some((c) => c.title === 'Hook testi kartı'), 'kritik açık iş "urgent" listesinde');
});

test('uzayan tarama: 202 + Location; art arda istek aynı taramaya bağlanır; bitince 200', async () => {
  gate = new Promise((ok) => (release = ok));
  const before = calls;
  const a = await scan({}, '?wait=0');
  assert.equal(a.status, 202);
  const loc = a.headers.get('location')!;
  assert.match(loc, /^https:\/\/gunes\.test\/hook\/scan\/[0-9a-f-]{36}$/);
  assert.equal(a.headers.get('retry-after'), '15');
  const b = await scan({}, '?wait=0');
  assert.equal(b.status, 202);
  assert.equal(((await b.json()) as { id: string }).id, ((await a.json()) as { id: string }).id, 'aynı tarama');
  assert.equal(calls, before + 1, 'ikinci tarama başlatılmadı');

  const id = loc.split('/').pop();
  assert.equal((await fetch(`${base}/hook/scan/${id}?wait=0`, { headers: h })).status, 202);
  release();
  const done = await fetch(`${base}/hook/scan/${id}?wait=10`, { headers: h });
  assert.equal(done.status, 200);
  assert.equal(((await done.json()) as { status: string }).status, 'ok');
});

test('bilinmeyen tarama kimliği 404, geçersiz kind 400', async () => {
  assert.equal((await fetch(`${base}/hook/scan/yok`, { headers: h })).status, 404);
  assert.equal((await scan({ kind: 'weekly' })).status, 400);
});

test('tarama hatası: 200 + status=error (Power Automate koşulla yakalayabilsin)', async () => {
  const bad = hookApp({ key: KEY, store, run: async () => { throw new Error('claude yok'); } });
  const s = await new Promise<ReturnType<typeof bad.listen>>((ok) => { const x = bad.listen(0, '127.0.0.1', () => ok(x)); });
  try {
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/hook/scan?wait=5`, { method: 'POST', headers: h, body: '{}' });
    const j = (await r.json()) as { status: string; message: string };
    assert.equal(r.status, 200);
    assert.equal(j.status, 'error');
    assert.match(j.message, /claude yok/);
  } finally {
    s.close();
  }
});
