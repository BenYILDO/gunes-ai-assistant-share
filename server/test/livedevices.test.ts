import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMatch, concatArgs, newLive, parseHelperLine, rawName, updateSilence, type NativeInfo } from '../src/meetings/capture.js';
import { liveAlertText } from '../src/meetings/livealert.js';

const info = (): NativeInfo => ({ meetingId: 'm', startedAt: 0, micOk: false, sysOk: 0, devices: [], error: null, fromCall: false, inPerson: false, stopping: false });

test('yardımcı satırları: DEVLIST, LVL, SEG', () => {
  const i = info();
  parseHelperLine('DEVLIST|{"in":["Mikrofon A","Kulaklık (X)"],"out":["Hoparlör | B"]}', i);
  assert.deepEqual(i.live?.available, { in: ['Mikrofon A', 'Kulaklık (X)'], out: ['Hoparlör | B'] });
  parseHelperLine('LVL|mic-0|-23.5|Mikrofon A', i);
  parseHelperLine('LVL|sys-0|-120.0|Hoparlör | B', i);
  assert.equal(i.live?.levels['mic-0']?.kind, 'mikrofon');
  assert.equal(i.live?.levels['sys-0']?.name, 'Hoparlör | B');
  assert.equal(i.live?.levels['sys-0']?.db, -120);
  parseHelperLine('LVL|mic-1|abc|x', i); // sayı değil: yoksay
  assert.equal(i.live?.levels['mic-1'], undefined);
  parseHelperLine('DEVLIST|{bozuk', i); // bozuk json: çökmez
  parseHelperLine('SEG|2', i);
  assert.equal(i.live?.segment, 2);
  assert.deepEqual(i.live?.levels, {}, 'yeni parçada seviyeler sıfırlanır');
});

test('sessizlik: seviye eşiğin altındaysa süre başlar, ses gelince sıfırlanır', () => {
  const l = newLive();
  const now = 100_000;
  l.levels = { 'mic-0': { kind: 'mikrofon', name: 'm', db: -30, at: now }, 'sys-0': { kind: 'cikis', name: 's', db: -120, at: now } };
  updateSilence(l, now);
  assert.equal(l.micSilentSince, null);
  assert.equal(l.remoteSilentSince, now);
  l.levels['sys-0']!.at = now + 5000;
  l.levels['mic-0']!.at = now + 5000;
  updateSilence(l, now + 5000);
  assert.equal(l.remoteSilentSince, now, 'sessizlik başlangıcı korunur');
  l.levels['sys-0']!.db = -35;
  updateSilence(l, now + 6000);
  assert.equal(l.remoteSilentSince, null);
  // hiç çıkış yoksa (yüz yüze) karşı taraf sessizliği izlenmez
  const p = newLive();
  p.levels = { 'mic-0': { kind: 'mikrofon', name: 'm', db: -120, at: now } };
  updateSilence(p, now);
  assert.equal(p.remoteSilentSince, null);
  assert.equal(p.micSilentSince, now);
});

test('kayıt parçası dosya adları', () => {
  assert.deepEqual(rawName('mic-0.raw'), { seg: 0, kind: 'mic' });
  assert.deepEqual(rawName('mic.raw'), { seg: 0, kind: 'mic' });
  assert.deepEqual(rawName('sys-1.raw'), { seg: 0, kind: 'sys' });
  assert.deepEqual(rawName('s2-sys-1.raw'), { seg: 2, kind: 'sys' });
  assert.deepEqual(rawName('s10-mic-3.raw'), { seg: 10, kind: 'mic' });
  assert.equal(rawName('capture.wav'), null);
  assert.equal(rawName('../s1-mic-0.raw'), null);
});

test('parçaları ekleme: tek kanallılar stereoya taşınır, sırayla birleşir', () => {
  const a = concatArgs([{ file: 'a.wav', layout: 'stereo' }, { file: 'b.wav', layout: 'mic' }, { file: 'c.wav', layout: 'sys' }], 'out.wav')!;
  const f = a[a.indexOf('-filter_complex') + 1]!;
  assert.match(f, /\[0:a\]anull\[x0\]/);
  assert.match(f, /\[1:a\]pan=stereo\|c0=c0\|c1=0\*c0\[x1\]/);
  assert.match(f, /\[2:a\]pan=stereo\|c0=0\*c0\|c1=c0\[x2\]/);
  assert.match(f, /\[x0\]\[x1\]\[x2\]concat=n=3:v=0:a=1\[a\]/);
  assert.deepEqual(a.filter((x, i) => a[i - 1] === '-i'), ['a.wav', 'b.wav', 'c.wav']);
  assert.equal(concatArgs([], 'o.wav'), null);
});

test('cihaz adı parçası: ayırıcı ve satır sonu temizlenir (komut enjeksiyonu yok)', () => {
  assert.equal(cleanMatch('AirPods|x\nq'), 'AirPods x q');
  assert.equal(cleanMatch(5), '');
  assert.equal(cleanMatch('a'.repeat(300)).length, 120);
});

test('"ses yok" uyarı metni', () => {
  const r = liveAlertText('remote', 50);
  assert.match(r.message, /50 sn/);
  assert.match(r.message, /ses var mı/);
  assert.match(liveAlertText('mic', 30).title, /Mikrofon/);
});
