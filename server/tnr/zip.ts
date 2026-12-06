/**
 * Lecture d'une archive zip en memoire, sans dependance (node:zlib suffit) : les artefacts
 * de pipeline Azure DevOps ne se telechargent qu'en zip.
 *
 * Gere les methodes "stored" (0) et "deflate" (8), via le repertoire central (qui porte les
 * tailles meme quand l'entree locale utilise un "data descriptor"). Pas de zip64 ni de
 * chiffrement : ces archives sont refusees, ou leurs entrees ignorees.
 * Format : https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT (sections 4.3.7, 4.3.12, 4.3.16)
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  size: number;
  compressedSize: number;
  method: number;
  encrypted: boolean;
  localOffset: number;
}

export class ZipError extends Error {
  readonly expose = true;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Entrees de l'archive (fichiers seulement, pas les dossiers). */
export function listZip(buf: Buffer): ZipEntry[] {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('Archive zip illisible (fin de repertoire introuvable).');
  const count = buf.readUInt16LE(eocd + 10);
  const offset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new ZipError('Archive zip64 non prise en charge.');

  const entries: ZipEntry[] = [];
  let p = offset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new ZipError('Archive zip illisible (repertoire central).');
    const nameLength = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLength);
    const entry: ZipEntry = {
      name,
      method: buf.readUInt16LE(p + 10),
      encrypted: (buf.readUInt16LE(p + 8) & 1) === 1,
      compressedSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
    };
    if (!name.endsWith('/')) entries.push(entry);
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return entries;
}

/** Contenu decompresse d'une entree, refuse au-dela de `maxBytes`. */
export function readZipEntry(buf: Buffer, entry: ZipEntry, maxBytes: number): Buffer {
  if (entry.encrypted) throw new ZipError(`Entree chiffree : ${entry.name}`);
  if (entry.size > maxBytes) throw new ZipError(`Entree trop volumineuse : ${entry.name}`);
  const p = entry.localOffset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== LOCAL) throw new ZipError(`Entree illisible : ${entry.name}`);
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const raw = buf.subarray(start, start + entry.compressedSize);
  if (raw.length !== entry.compressedSize) throw new ZipError(`Entree tronquee : ${entry.name}`);
  let data: Buffer;
  if (entry.method === 0) data = Buffer.from(raw);
  else if (entry.method === 8) data = inflateRawSync(raw, { maxOutputLength: maxBytes });
  else throw new ZipError(`Compression non prise en charge (${entry.method}) : ${entry.name}`);
  if (data.length !== entry.size) throw new ZipError(`Taille inattendue : ${entry.name}`);
  return data;
}
