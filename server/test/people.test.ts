import './env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getStore } from '../src/store/index.js';
import { addMeetingLines, ensurePerson, personStub } from '../src/meetings/people.js';
import { transcriptText } from '../src/meetings/pipeline.js';

test('kişi sayfasına toplantı satırı: başlığın altına, aynı toplantı iki kez eklenmez', () => {
  const a = addMeetingLines(personStub('Ali Veli'), 'toplanti-1', ['- 2026-11-16: [[toplanti-1]] — özet', '  - Aksiyon: rapor (cuma)']);
  assert.match(a, /## Toplantılar\n- 2026-11-16: \[\[toplanti-1\]\]/);
  assert.equal(addMeetingLines(a, 'toplanti-1', ['- x [[toplanti-1]]']), a);
  const b = addMeetingLines(a, 'toplanti-2', ['- 2026-11-17: [[toplanti-2]] — ikinci']);
  assert.ok(b.indexOf('toplanti-2') < b.indexOf('toplanti-1'), 'yeni satır üstte');
  assert.match(addMeetingLines('# Ali\n', 's', ['- [[s]]']), /## Toplantılar\n- \[\[s\]\]/);
});

test('wiki kişi sayfası yoksa açılır, varsa (yazım farkıyla da) yenisi açılmaz', async () => {
  const store = getStore();
  const sl = await ensurePerson(store, 'Yeni Kişi');
  assert.equal(sl, 'yeni-kisi');
  const page = await store.getWikiPage('yeni-kisi');
  assert.equal(page?.kind, 'person');
  assert.doesNotMatch(page!.content, /embedding|vektör/i);
  assert.equal(await ensurePerson(store, 'YENİ KİŞİ'), 'yeni-kisi');
  assert.equal(await ensurePerson(store, 'x'), null);
});

test('gürültü satırları transkript metnine girmez', () => {
  const t = transcriptText([
    { b: 0, e: 2, text: 'Merhaba', speaker: 'Ali Veli', score: 0.9, cluster: null },
    { b: 3, e: 4, text: 'hışırtı', speaker: null, score: null, cluster: null, noise: true },
  ]);
  assert.match(t, /Merhaba/);
  assert.doesNotMatch(t, /hışırtı/);
});
