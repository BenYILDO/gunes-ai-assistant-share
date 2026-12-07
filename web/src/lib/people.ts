/** Konuşmacı adlandırırken aday kişiler: toplantı katılımcıları, sonra wiki'deki kişi sayfaları. */
const fold = (s: string) => s.toLocaleLowerCase('tr').replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c').replace(/\s+/g, ' ').trim();

export const samePerson = (a: string, b: string) => fold(a) === fold(b);

export interface Candidates {
  /** takvim katılımcıları (henüz tanınmış görünmeyenler önde) */
  attendees: string[];
  /** wiki'de kişi sayfası olup katılımcı listesinde olmayanlar */
  wiki: string[];
}

export function personCandidates(attendees: string[], knownNames: string[], wikiPeople: string[]): Candidates {
  const haveKnown = (n: string) => knownNames.some((k) => samePerson(k, n));
  const ordered = [...attendees.filter((a) => !haveKnown(a)), ...attendees.filter(haveKnown)];
  const wiki = wikiPeople.filter((w) => !attendees.some((a) => samePerson(a, w)));
  return { attendees: ordered, wiki: [...new Set(wiki)].sort((x, y) => x.localeCompare(y, 'tr')) };
}

/** Yazılan ad wiki'de var mı? (kişi sayfası olarak) */
export const inWiki = (name: string, wikiPeople: string[]) => wikiPeople.some((w) => samePerson(w, name));
