/**
 * .docx → düz metin (Teams "Transkripti indir" Word dosyası gibi). Ek paket yok: .docx bir zip'tir, içinden
 * word/document.xml okunur (Node zlib). Yalnızca metin çıkarılır; makro/bağlantı/görsel çalıştırılmaz ya da açılmaz.
 */
import { inflateRawSync } from 'node:zlib';

const MAX_XML = 20 * 1024 * 1024; // zip bombasına karşı açılmış boyut sınırı

export function isZip(buf: Buffer) {
  return buf.length > 22 && buf.readUInt32LE(0) === 0x04034b50;
}

/** Zip içinden tek bir dosyayı okur (merkezi dizin üzerinden); yoksa null. */
export function readZipEntry(buf: Buffer, wanted: string): Buffer | null {
  // Bitiş kaydı (EOCD): sondan geriye doğru ara (yorum alanı olabilir)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === wanted) {
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      if (method === 0) return data.length <= MAX_XML ? data : null;
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_XML });
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const c = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(c) && c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
    }
    return ENT[e.toLowerCase()] ?? m;
  });

/** document.xml → satır satır metin (her paragraf bir satır). */
export function docxXmlToText(xml: string) {
  return decode(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function docxToText(buf: Buffer): string {
  if (!isZip(buf)) throw new Error('Bu bir .docx (Word) dosyası değil.');
  const xml = readZipEntry(buf, 'word/document.xml');
  if (!xml) throw new Error('Word dosyasında metin bulunamadı (word/document.xml yok ya da çok büyük).');
  return docxXmlToText(xml.toString('utf8'));
}
