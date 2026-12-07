import './env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalName, isGenericLabel, looksLikeName, parseTranscript } from '../src/meetings/transcript.js';

test('Teams (ad + süre, metin sonraki satırda)', () => {
  const p = parseTranscript('Yıldıray Sürmen   0:05\nMerhaba herkese, toplantıya başlayalım.\n\nCemil Yılmaz   0:20\nTamam, sunumu paylaşıyorum.\nBir dakika.\n');
  assert.equal(p.cues.length, 2);
  assert.deepEqual(p.speakers, ['Yıldıray Sürmen', 'Cemil Yılmaz']);
  assert.equal(p.cues[0]!.b, 5);
  assert.equal(p.cues[1]!.b, 20);
  assert.match(p.cues[1]!.text, /paylaşıyorum\. Bir dakika\./);
  assert.ok(p.hasTimes);
});

test('[00:05] Ad: metin ve Ad: metin', () => {
  const a = parseTranscript('[00:05] Ayşe Kaya: Merhaba.\n[00:12] Cemil: Selam, nasılsınız?');
  assert.deepEqual(a.speakers, ['Ayşe Kaya', 'Cemil']);
  const b = parseTranscript('Ayşe Kaya: Merhaba.\nCemil: Selam.\nAyşe Kaya: Başlayalım.');
  assert.equal(b.cues.length, 3);
  assert.equal(b.hasTimes, false);
  assert.ok(b.cues[1]!.b >= b.cues[0]!.e - 0.2); // zaman konuşma hızından tahmin edilir
});

test('VTT: <v Ad> etiketi ve zaman aralığı', () => {
  const p = parseTranscript('WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v Ayşe Kaya>Merhaba herkese.</v>\n\n2\n00:00:04.500 --> 00:00:08.000\n<v Cemil Yılmaz>Selam.</v>');
  assert.equal(p.format, 'vtt');
  assert.deepEqual(p.speakers, ['Ayşe Kaya', 'Cemil Yılmaz']);
  assert.equal(p.cues[0]!.e, 4);
});

test('düz metin: konuşmacı yok, tüm metin korunur', () => {
  const p = parseTranscript('Bugün bütçeyi konuştuk. Karar verildi.\n\nİkinci paragraf burada başlıyor.');
  assert.equal(p.speakers.length, 0);
  assert.ok(p.cues.length >= 1);
  assert.match(p.cues.map((c) => c.text).join(' '), /Karar verildi\. İkinci paragraf/);
});

test('Not:/Evet gibi başlıklar ad sayılmaz; Katılımcılar satırı okunur', () => {
  assert.equal(looksLikeName('Not'), false);
  assert.equal(looksLikeName('Evet'), false);
  assert.equal(looksLikeName('merhaba herkese'), false);
  assert.equal(looksLikeName('Ayşe Kaya'), true);
  const p = parseTranscript('Katılımcılar: Ayşe Kaya, Cemil Yılmaz (Logo)\nAyşe Kaya: Başlayalım.\nNot: bunu unutmayalım.');
  assert.deepEqual(p.headerAttendees, ['Ayşe Kaya', 'Cemil Yılmaz']);
  assert.deepEqual(p.speakers, ['Ayşe Kaya']);
  assert.match(p.cues[0]!.text, /Not: bunu unutmayalım/);
});

test('genel etiketler ad değildir; uzun metin parçalanır', () => {
  assert.equal(isGenericLabel('Konuşmacı 2'), true);
  assert.equal(isGenericLabel('Speaker 1'), true);
  assert.equal(isGenericLabel('+90 532 111 22 33'), true);
  assert.equal(isGenericLabel('Ayşe Kaya'), false);
  const long = `Ayşe Kaya: ${'Bu bir cümledir. '.repeat(120)}`;
  assert.ok(parseTranscript(long).cues.length > 1);
});

test('canonicalName: farklı yazım aynı kişiye eşlenir, belirsizse dokunmaz', () => {
  assert.equal(canonicalName('Yildiray SURMEN', ['Yıldıray Sürmen'], 'Yıldıray Sürmen'), 'Yıldıray Sürmen');
  assert.equal(canonicalName('Cemil', ['Cemil Yılmaz'], 'X Y'), 'Cemil Yılmaz');
  assert.equal(canonicalName('Cemil', ['Cemil Yılmaz', 'Cemil Kaya'], 'X Y'), 'Cemil');
  assert.equal(canonicalName('Yıldıray Sürmen (Ben)', [], 'Yıldıray Sürmen'), 'Yıldıray Sürmen');
});

test('içe aktarma: review durumunda toplantı, katılımcılar metinden, genel etiket adlandırılabilir, ses profili oluşmaz', async () => {
  const { importTranscript } = await import('../src/meetings/transcript.js');
  const { nameSpeaker } = await import('../src/meetings/pipeline.js');
  const { getStore } = await import('../src/store/index.js');
  const store = getStore();
  const text = 'Katılımcılar: Ayşe Kaya, Cemil Yılmaz\n[00:05] Ayşe Kaya: Merhaba, başlayalım.\n[00:12] Konuşmacı 1: Bütçe onaylandı.\n[00:20] Ayşe Kaya: Teşekkürler.';
  const r = await importTranscript({ text, title: 'Deneme toplantısı', attendees: ['Zeynep Demir'], startedAt: '2026-11-13T15:00:00Z' });
  assert.equal(r.meeting.status, 'review');
  assert.equal(r.meeting.source, 'upload');
  assert.equal(r.meeting.audio_file, null);
  assert.equal(r.detected.unnamed, 1);
  // elle eklenen + başlıktaki + konuşan kişiler
  for (const n of ['Zeynep Demir', 'Ayşe Kaya', 'Cemil Yılmaz']) assert.ok(r.meeting.attendees.includes(n), n);
  assert.ok(!r.meeting.attendees.some((a) => /konuşmacı/i.test(a)));
  const unknown = r.meeting.speakers.find((s) => s.kind === 'unknown');
  assert.ok(unknown && !unknown.embedding);

  const named = await nameSpeaker(r.meeting.id, unknown!.id, 'Cemil Yılmaz');
  assert.ok(named.speakers.every((s) => s.kind === 'known'));
  assert.ok(named.transcript.some((c) => c.speaker === 'Cemil Yılmaz'));
  assert.equal((await store.listVoiceProfiles()).length, 0); // vektör yok: biyometrik profil oluşmadı
});

test('özgün transkript: varsayılan saklanır (bire bir), keepOriginal:false ile saklanmaz', async () => {
  const { importTranscript } = await import('../src/meetings/transcript.js');
  const { hasOriginalTranscript, originalTranscriptPath, removeMeetingFiles } = await import('../src/meetings/pipeline.js');
  const { readFileSync } = await import('node:fs');
  const text = '[00:05] Ayşe Kaya: Özgün cümle, hiç değişmemeli.\n[00:12] Cemil Yılmaz: Tamam.';
  const kept = await importTranscript({ text, title: 'Saklanan' });
  assert.ok(hasOriginalTranscript(kept.meeting.id));
  assert.equal(readFileSync(originalTranscriptPath(kept.meeting.id), 'utf8'), text);
  const dropped = await importTranscript({ text, title: 'Saklanmayan', keepOriginal: false });
  assert.ok(!hasOriginalTranscript(dropped.meeting.id));
  removeMeetingFiles(kept.meeting.id);
  assert.ok(!hasOriginalTranscript(kept.meeting.id)); // toplantı silinince özgün metin de gider
});

test('docx: zip içinden metin çıkarılır, transkript olarak ayrışır; bozuk dosya reddedilir', async () => {
  const { deflateRawSync } = await import('node:zlib');
  const { docxToText } = await import('../src/meetings/docx.js');
  const xml = '<w:document><w:body><w:p><w:r><w:t>Ay\u015fe Kaya   0:05</w:t></w:r></w:p><w:p><w:r><w:t>Merhaba &amp; ho\u015f geldiniz.</w:t></w:r></w:p><w:p><w:r><w:t>Cemil Y\u0131lmaz</w:t></w:r><w:r><w:tab/><w:t>0:20</w:t></w:r></w:p><w:p><w:r><w:t>Tamam.</w:t></w:r></w:p></w:body></w:document>';
  const name = Buffer.from('word/document.xml');
  const data = deflateRawSync(Buffer.from(xml, 'utf8'));
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(data.length, 18);
  lh.writeUInt16LE(name.length, 26);
  const local = Buffer.concat([lh, name, data]);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(8, 10);
  ch.writeUInt32LE(data.length, 20);
  ch.writeUInt16LE(name.length, 28);
  ch.writeUInt32LE(0, 42);
  const central = Buffer.concat([ch, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  const zip = Buffer.concat([local, central, end]);

  const text = docxToText(zip);
  assert.match(text, /Merhaba & hoş geldiniz\./);
  const p = parseTranscript(text);
  assert.deepEqual(p.speakers, ['Ayşe Kaya', 'Cemil Yılmaz']);
  assert.equal(p.cues[1]!.b, 20);
  assert.throws(() => docxToText(Buffer.from('bu bir zip degil, düz metin dosyası')), /docx/);
});
