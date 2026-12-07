import test from 'node:test';
import assert from 'node:assert/strict';
import { inWiki, personCandidates, samePerson } from '../src/lib/people.ts';

test('aynı kişi: Türkçe harf ve büyük/küçük fark etmez', () => {
  assert.equal(samePerson('Yıldıray SÜRMEN', 'yildiray surmen'), true);
  assert.equal(samePerson('Ali Veli', 'Ali Can'), false);
});

test('adaylar: katılımcılar (tanınmamışlar önde), sonra katılımcıda olmayan wiki kişileri', () => {
  const c = personCandidates(['Ali Veli', 'Ayşe Kaya'], ['Ali Veli'], ['ali veli', 'Zeynep Ak', 'Berk Er']);
  assert.deepEqual(c.attendees, ['Ayşe Kaya', 'Ali Veli']);
  assert.deepEqual(c.wiki, ['Berk Er', 'Zeynep Ak']);
});

test('wiki var mı', () => {
  assert.equal(inWiki('zeynep ak', ['Zeynep Ak']), true);
  assert.equal(inWiki('Yeni Biri', ['Zeynep Ak']), false);
});
