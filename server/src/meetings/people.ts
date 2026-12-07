/**
 * Toplantıdaki kişiler ↔ wiki. Adlandırılan/tanınan konuşmacı için wiki'de `person` sayfası yoksa açılır;
 * toplantı bitince kişinin sayfasına "Toplantılar" satırı (ve ona atanan aksiyonlar) eklenir.
 * Ses vektörü/kaydı wiki'ye ASLA girmez (biyometrik veri): yalnızca ad ve toplantı bağlantısı.
 */
import { extractLinks, slugify } from '../wiki.js';
import type { Store } from '../store/index.js';
import { sameName } from './voices.js';

export function personStub(name: string) {
  return `# ${name}\n\nToplantılarda konuşan kişi. Ne üzerinde çalıştığımız ve neler konuştuğumuz aşağıdaki toplantı bağlantılarından izlenir.\n\n## Toplantılar\n`;
}

/** Kişi sayfasına bir toplantının satırlarını ekler (aynı toplantı iki kez eklenmez). Yeni satırlar başlığın hemen altına gelir. */
export function addMeetingLines(content: string, meetingSlug: string, lines: string[]) {
  if (!lines.length || content.includes(`[[${meetingSlug}]]`)) return content;
  const block = lines.join('\n');
  return /^## Toplantılar[ \t]*$/m.test(content) ? content.replace(/^## Toplantılar[ \t]*$/m, (h) => `${h}\n${block}`) : `${content.trimEnd()}\n\n## Toplantılar\n${block}\n`;
}

/** Wiki'de bu kişinin sayfasının slug'ını döner; yoksa `person` sayfası açar. Ad geçersizse null. */
export async function ensurePerson(store: Store, name: string): Promise<string | null> {
  const clean = name.trim().replace(/\s+/g, ' ');
  const sl = slugify(clean);
  if (clean.length < 2 || !sl) return null;
  const metas = await store.listWikiMeta();
  if (metas.some((p) => p.slug === sl)) return sl; // aynı slug'lı sayfa (tür ne olursa olsun) varsa dokunma, bağla
  const hit = metas.find((p) => p.kind === 'person' && sameName(p.title, clean));
  if (hit) return hit.slug;
  const content = personStub(clean);
  await store.upsertWikiPage({ slug: sl, title: clean, kind: 'person', summary: 'Toplantılardan tanınan kişi', content, links: extractLinks(content), sources: [] });
  return sl;
}
