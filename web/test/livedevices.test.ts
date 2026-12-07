import test from 'node:test';
import assert from 'node:assert/strict';
import { levelPct, liveHint, selectedName } from '../src/lib/liveDevices.ts';

const base = { inPerson: false, remoteSilentSec: 0, micSilentSec: 0, callJoined: true, sel: { mic: '', spk: '' }, available: { in: ['Mik'], out: ['Hoparlör', 'Kulaklık'] }, error: null };

test('seviye çubuğu: -70 boş, -20 dolu', () => {
  assert.equal(levelPct(-120), 0);
  assert.equal(levelPct(-70), 0);
  assert.equal(levelPct(-45), 50);
  assert.equal(levelPct(-10), 100);
});

test('seçili cihaz adı: parça eşleşir, yoksa otomatik', () => {
  assert.equal(selectedName(['Kulaklık (AirPods)', 'Hoparlör'], 'airpods'), 'Kulaklık (AirPods)');
  assert.equal(selectedName(['Hoparlör'], 'airpods'), '');
  assert.equal(selectedName(['Hoparlör'], ''), '');
});

test('ses yok teşhisi: yalnızca arama sürerken uyarı', () => {
  assert.equal(liveHint({ ...base, remoteSilentSec: 5 }), null);
  const w = liveHint({ ...base, remoteSilentSec: 30 });
  assert.equal(w?.level, 'warn');
  assert.match(w!.text, /30 sn/);
  assert.match(w!.text, /Hands-Free/);
  assert.equal(liveHint({ ...base, remoteSilentSec: 30, callJoined: false })?.level, 'info');
  assert.match(liveHint({ ...base, micSilentSec: 25 })!.text, /Mikrofondan/);
  assert.equal(liveHint({ ...base, inPerson: true, remoteSilentSec: 99 }), null);
  assert.equal(liveHint({ ...base, error: 'Mikrofon açılamadı' })?.text, 'Mikrofon açılamadı');
});
