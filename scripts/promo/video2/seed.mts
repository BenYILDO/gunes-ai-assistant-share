/**
 * Tanıtım videosu için ekran görüntüsü verisi (YALNIZCA yerel/geçici veri klasöründe; tümü uydurmadır).
 *   GUNES_DATA_DIR=<gecici> SUPABASE_URL= SUPABASE_SERVICE_ROLE_KEY= node --import tsx scripts/promo/video2/seed.mts
 * Önce `node --import tsx server/src/demo.ts` ile örnek pano/olay verisi yüklenmiş olmalı.
 */
import { getStore } from '../../../server/src/store/index.js';
import { markInPerson } from '../../../server/src/meetings/pipeline.js';
import { newPet } from '../../../server/src/pet.js';
import { createNudge } from '../../../server/src/nudges.js';

const store = getStore();
if (store.mode !== 'local') {
  console.error('Yerel mod değil: Supabase bağlı, hiçbir şey yazılmadı.');
  process.exit(1);
}
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

// ---- 1) İnceleme bekleyen toplantı (sahte katılımcılar)
const c = (b: number, text: string, speaker: string | null, cluster: string | null = null, raw?: string) => ({ b, e: b + 6, text, speaker, score: speaker ? 0.71 : null, cluster, ...(raw ? { raw } : {}) });
const transcript = [
  c(4, 'Günaydın herkese, haftalık operasyon toplantısına başlayalım.', 'Selin Demir'),
  c(11, 'Liman randevusunu Pazartesi sabahına almıştık, onu teyit edelim.', 'Selin Demir'),
  c(19, 'Teyit aldım, gümrük tarafı Perşembe günü evrak istiyor.', 'Murat Yılmaz', null, 'Teyit aldım, gümrük tarafı perşembe günü evrak istiyor'),
  c(27, 'Evrakı ben tamamlarım, yarın öğleye kadar hazır olur.', null, 'ses-1'),
  c(35, 'Konteyner yer değişimi için ek süre gerekebilir.', 'Murat Yılmaz'),
  c(43, 'Ek süre talebini bugün iletelim, onayı bekleyelim.', 'Selin Demir'),
  c(52, 'Fatura onay akışında bir gecikme var, Cuma\'ya kadar kapatalım.', null, 'ses-1'),
  c(61, 'Tamam, haftaya kadar kapanmazsa yönetime taşırız.', 'Selin Demir'),
  c(70, 'Bir sonraki toplantı gelecek hafta aynı saatte.', 'Murat Yılmaz'),
];
const speakers = [
  { id: 'Selin Demir', name: 'Selin Demir', kind: 'known', cues: 4, seconds: 540, samples: [{ b: 4, e: 10 }] },
  { id: 'Murat Yılmaz', name: 'Murat Yılmaz', kind: 'known', cues: 3, seconds: 330, samples: [{ b: 19, e: 25 }] },
  { id: 'ses-1', name: null, kind: 'unknown', cues: 2, seconds: 210, samples: [{ b: 27, e: 33 }, { b: 52, e: 58 }], embedding: [1, 0, 0] },
] as const;
const proposals = [
  { id: 'p1', kind: 'create_card', title: 'Kart aç: Gümrük evrakını tamamla', reason: 'Ses 1: "Evrakı ben tamamlarım, yarın öğleye kadar hazır olur."', status: 'pending', payload: { title: 'Gümrük evrakını tamamla', description: 'Perşembe günü gümrük tarafına evrak gidecek; yarın öğleye kadar hazır olmalı.', priority: 'high', due_date: null, requested_by: 'Murat Yılmaz', status: 'todo' } },
  { id: 'p2', kind: 'remember', title: 'Hafızaya al: Liman randevusu Perşembe', reason: 'Toplantıda randevunun Perşembe\'ye alındığı netleşti.', status: 'pending', payload: { kind: 'memory', content: 'Liman randevusu Perşembe sabahına alındı; gümrük evrakı öncesinde hazır olmalı.', importance: 3 } },
  { id: 'p3', kind: 'followup_mail', title: 'Takip maili taslağı: Selin Demir, Murat Yılmaz', reason: 'Ek süre talebi ve evrak sorumluluğu iletilmeli.', status: 'pending', payload: { to: ['Selin Demir', 'Murat Yılmaz'], subject: 'Haftalık operasyon: kararlar ve aksiyonlar', points: ['Liman randevusu Perşembe sabahına alındı', 'Gümrük evrakı yarın öğleye kadar hazır olacak', 'Ek süre talebi bugün iletilecek'] }, draft: 'Merhaba Selin Hanım, Murat Bey,\n\nBugünkü toplantının özeti:\n• Liman randevusu Perşembe sabahına alındı\n• Gümrük evrakı yarın öğleye kadar hazır olacak\n• Ek süre talebi bugün iletilecek\n\nİyi çalışmalar.' },
] as const;

const m1 = await store.createMeeting({
  title: 'Haftalık operasyon toplantısı', source: 'live', status: 'review', step: '', started_at: ago(2), duration_sec: 1260,
  attendees: ['Selin Demir', 'Murat Yılmaz', 'Kaan Arslan'], transcript: transcript as never, speakers: speakers as never,
  analysis: {
    ozet: 'Liman randevusu Perşembe sabahına alındı. Gümrük evrakı yarın öğleye kadar hazırlanacak. Konteyner yer değişimi için ek süre talebi bugün iletilecek; fatura onay gecikmesi haftaya kadar kapanmazsa yönetime taşınacak.',
    konular: ['Liman randevusu', 'Gümrük evrakı', 'Ek süre talebi', 'Fatura onay akışı'],
    kararlar: ['Liman randevusu Perşembe sabahına alındı', 'Ek süre talebi bugün iletilecek', 'Fatura gecikmesi haftaya kadar kapanmazsa yönetime taşınacak'],
    aksiyonlar: [{ kim: 'Murat Yılmaz', ne: 'Gümrük evrakını tamamla', ne_zaman: 'Yarın öğlene kadar' }, { kim: 'Selin Demir', ne: 'Ek süre talebini ilet', ne_zaman: 'Bugün' }],
  },
  proposals: proposals as never,
} as never);
await store.updateMeeting(m1.id, { summary: null } as never).catch(() => {});

// ---- 2) Yüz yüze işlenmiş toplantı + 3) bir tane daha (liste dolu görünsün)
const m2 = await store.createMeeting({
  title: 'Liman teslim planı', source: 'live', status: 'done', step: '', started_at: ago(26), duration_sec: 1800, wiki_slug: 'toplanti-liman-teslim-plani',
  attendees: ['Selin Demir', 'Kaan Arslan'], transcript: transcript.slice(0, 4) as never,
  speakers: [{ id: 'Selin Demir', name: 'Selin Demir', kind: 'known', cues: 2, seconds: 600, samples: [] }, { id: 'Kaan Arslan', name: 'Kaan Arslan', kind: 'known', cues: 2, seconds: 500, samples: [] }] as never,
  analysis: { ozet: 'Teslim planı onaylandı.', konular: [], kararlar: ['Teslim Cuma'], aksiyonlar: [] }, proposals: [],
} as never);
markInPerson(m2.id);
await store.createMeeting({
  title: 'Tedarikçi fiyat görüşmesi', source: 'live', status: 'done', step: '', started_at: ago(50), duration_sec: 2400, wiki_slug: 'toplanti-tedarikci-fiyat-gorusmesi',
  attendees: ['Murat Yılmaz'], transcript: transcript.slice(0, 3) as never, speakers: [{ id: 'Murat Yılmaz', name: 'Murat Yılmaz', kind: 'known', cues: 3, seconds: 900, samples: [] }] as never,
  analysis: { ozet: 'Fiyat revizyonu görüşüldü.', konular: [], kararlar: [], aksiyonlar: [] }, proposals: [],
} as never);

// ---- Ses profilleri (yalnızca adlar; vektörler sahte)
for (const n of ['Selin Demir', 'Murat Yılmaz', 'Kaan Arslan']) await store.upsertVoiceProfile({ name: n, embedding: [0.1, 0.2, 0.3], model: 'demo', samples: 4, source: 'manual' });

// ---- Güneş sohbeti (sohbet panelinde görünsün)
const ses = await store.createChatSession('demo-claude-session', 'Toplantı incelemesi');
const say = async (role: 'user' | 'assistant', content: string, tools: string[] = []) => void (await store.addChatMessage({ session_id: ses.id, role, content, tools }));
await say('user', 'Haftalık operasyon toplantısını birlikte inceleyelim.');
await say('assistant', 'Toplantıya baktım: 3 kişi, 21 dk. **1 tanınmayan ses** var; konuşmalarına göre Kaan Arslan olabilir mi? Onaylarsan adlandırırım.', ['list_meetings', 'read_meeting']);
await say('user', 'Evet Kaan Arslan. Bir de 3. satırda "perşembe" yanlış duyulmuş, "Perşembe" olmalı.');
await say('assistant', 'Yaptım:\n- Ses 1 → **Kaan Arslan** (ses profili kaydedildi)\n- 3. satır düzeltildi, özgün metin saklandı\n\nSıradaki adım: özeti yenileyip **3 öneriyi** inceleyebiliriz. Hiçbirini sen onaylamadan uygulamam.', ['meeting_name_speaker', 'meeting_edit_lines']);

// ---- Evcil hayvan: açık, tilkiye geçmeye yakın
const pet = newPet();
Object.assign(pet, { enabled: true, name: 'Pamuk', streak: 7, bestStreak: 7, totalFeeds: 9, coins: 128, lifetime: 260, owned: ['bowl', 'ball', 'cushion'], lastFed: new Date().toISOString().slice(0, 10), achievements: { first_feed: ago(120), streak_3: ago(80), streak_7: ago(1), cards_1: ago(100), meeting_1: ago(40) } });
await store.setState('pet', JSON.stringify(pet));

// ---- Bugün ekranı: 28 dk sonra bir toplantı + hazırlık notu + gelen kutusu
const soon = new Date(Date.now() + 28 * 60_000).toISOString();
await store.insertEvents([
  { source: 'calendar', external_id: 'promo-cal-1', occurred_at: soon, from_name: 'Selin Demir', from_address: null, subject: 'Haftalık operasyon', summary: 'Haftalık operasyon toplantısı', excerpt: null, link: null, needs_reply: false, waiting_on: null, due_date: null, importance: 3, project_hint: null },
] as never);
await createNudge(
  store,
  'Haftalık operasyon toplantısına hazırlık',
  `📝 **Hazırlık notu** (30 dk önce hazır)

• Geçen toplantı: liman randevusu Perşembe'ye alındı
• Açık aksiyon: gümrük evrakı · Murat Yılmaz
• Soru: ek süre talebinin onayı ne durumda?

**Size sorularım:** fatura onay gecikmesini bu toplantıda gündeme alalım mı?`,
);
await createNudge(store, 'Acil: fatura onayı gecikti', 'Fatura onay akışı 2 gündür bekliyor; karar sizde. Kartı açıp bakalım mı?');
console.log('Tanıtım verisi yüklendi:', m1.id, '(inceleme), 2 tamamlanmış toplantı, sohbet, evcil hayvan açık.');
