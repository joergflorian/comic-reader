// Minimaler RAR5-Leser für Comics: liest nur die Kopfdaten (Blob.slice) und baut für eine einzelne
// Seite ein kleines "Mini-RAR", das libarchive.js entpacken kann. Die große Datei wird nie komplett geladen.
//
// Liest RAR5 und das ältere RAR4 (die meisten CBR sind RAR4). Funktioniert nur bei NICHT soliden Archiven ohne
// Verschlüsselung und ohne Mehrteil-Volumes. Andere Archive meldet der Scanner als unsupported; dafür gibt es tools/cbr2cbz.mjs.

const SIGNATURE = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];
// Standard-Endblock eines RAR5-Archivs (CRC32, Größe 3, Typ 5, Flags 4, End-Flags 0)
const END_BLOCK = new Uint8Array([0x1d, 0x77, 0x56, 0x51, 0x03, 0x05, 0x04, 0x00]);

const T_MAIN = 1, T_FILE = 2, T_ENCRYPT = 4, T_END = 5;

export class UnsupportedRarError extends Error {}

// RAR4: Signatur (7 Bytes) und Standard-Endblock (CRC 0x3DC4, Typ 0x7B, Flags 0x4000, Größe 7)
const SIGNATURE4 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00];
const END_BLOCK4 = new Uint8Array([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00]);

export function isRar5(head) {
  return SIGNATURE.every((b, i) => head[i] === b);
}
export function isRar4(head) {
  return SIGNATURE4.every((b, i) => head[i] === b);
}

function readVint(buf, pos) {
  let result = 0, mul = 1;
  for (let i = 0; i < 10; i++) {
    const b = buf[pos++];
    result += (b & 0x7f) * mul;   // kein Bit-Shift: Dateigrößen können > 2^31 sein
    if (!(b & 0x80)) return [result, pos];
    mul *= 128;
  }
  throw new UnsupportedRarError('Ungültiger Vint im RAR-Header');
}

/** Sucht im Extra-Bereich eines Kopfes (Einträge aus Länge, Typ, Daten) nach einem Eintrag dieses Typs. */
function hasRecord(buf, pos, end, wanted) {
  while (pos < end) {
    const [size, start] = readVint(buf, pos);
    if (!size) break;
    if (readVint(buf, start)[0] === wanted) return true;
    pos = start + size;
  }
  return false;
}

async function readBytes(blob, start, length) {
  return new Uint8Array(await blob.slice(start, Math.min(start + length, blob.size)).arrayBuffer());
}

/**
 * Liest alle Block-Kopfdaten.
 * @returns {{ entries: Array, mainBlock: Uint8Array }}  entries: { name, size, method, start, end, dataOffset, dataSize }
 */
export async function scanRar5(blob) {
  const head = await readBytes(blob, 0, 8);
  if (isRar4(head)) return scanRar4(blob);
  if (!isRar5(head)) throw new UnsupportedRarError('Kein RAR-Archiv');

  let pos = 8;
  let mainBlock = null;
  let solid = false;
  const entries = [];

  while (pos < blob.size) {
    const chunk = await readBytes(blob, pos, 4 + 10 + 4096);   // CRC + Größen-Vint + Kopf (meist < 4 KB)
    if (chunk.length < 6) break;
    const [headerSize, afterSize] = readVint(chunk, 4);
    const headerEnd = afterSize + headerSize;                  // relativ zu pos
    if (headerSize > 2 * 1024 * 1024 || !Number.isFinite(headerEnd)) throw new UnsupportedRarError('Ungültiger RAR-Header');   // beschädigt: nicht die ganze Datei einlesen
    let hdr = chunk;
    if (headerEnd > chunk.length) hdr = await readBytes(blob, pos, headerEnd);
    if (hdr.length < headerEnd) throw new UnsupportedRarError('Abgeschnittener RAR-Header');

    let p = afterSize;
    let type, flags, extraSize = 0, dataSize = 0;
    [type, p] = readVint(hdr, p);
    [flags, p] = readVint(hdr, p);
    if (flags & 0x1) [extraSize, p] = readVint(hdr, p);         // Extra-Bereich am Ende des Kopfes
    if (flags & 0x2) [dataSize, p] = readVint(hdr, p);

    if (type === T_ENCRYPT) throw new UnsupportedRarError('Verschlüsseltes Archiv');
    if (type === T_MAIN) {
      let af;
      [af, p] = readVint(hdr, p);
      if (af & 0x1) throw new UnsupportedRarError('Mehrteiliges Archiv (Volumes)');
      if (af & 0x4) solid = true;
      mainBlock = hdr.slice(0, headerEnd);
    } else if (type === T_FILE) {
      let fileFlags, size, attrs, compInfo;
      [fileFlags, p] = readVint(hdr, p);
      [size, p] = readVint(hdr, p);
      [attrs, p] = readVint(hdr, p);
      if (fileFlags & 0x2) p += 4;                              // mtime
      if (fileFlags & 0x4) p += 4;                              // CRC32
      [compInfo, p] = readVint(hdr, p);
      [, p] = readVint(hdr, p);                                 // Host-OS
      let nameLen;
      [nameLen, p] = readVint(hdr, p);
      const name = new TextDecoder().decode(hdr.subarray(p, p + nameLen));
      if (!(fileFlags & 0x1)) {                                 // keine Verzeichnisse
        if (hasRecord(hdr, headerEnd - extraSize, headerEnd, 1)) throw new UnsupportedRarError('Verschlüsseltes Archiv');
        if (flags & 0x18) throw new UnsupportedRarError('Datei über mehrere Volumes verteilt');
        if (compInfo & 0x40) solid = true;
        entries.push({
          name, size, method: (compInfo >> 7) & 7,
          start: pos, dataOffset: pos + headerEnd, dataSize, end: pos + headerEnd + dataSize,
        });
      }
    }

    pos += headerEnd + dataSize;
    if (type === T_END) break;
  }

  if (!mainBlock) throw new UnsupportedRarError('Hauptheader fehlt');
  if (solid) throw new UnsupportedRarError('Solides Archiv: Einzelzugriff nicht möglich');
  return { entries, mainBlock, fileSize: blob.size, version: 5 };
}

/** RAR4-Namen: Standardname (OEM) plus optional kodierter Unicode-Teil hinter einer 0 (Flag 0x200). */
function decodeName4(bytes, unicode) {
  const nul = bytes.indexOf(0);
  if (!unicode || nul < 0) return new TextDecoder('latin1').decode(nul < 0 ? bytes : bytes.subarray(0, nul));
  const std = bytes.subarray(0, nul), enc = bytes.subarray(nul + 1);
  const out = [];
  let ep = 0, dp = 0, flagBits = 0, flags = 0;
  const high = enc[ep++] << 8;
  while (ep < enc.length) {
    if (!flagBits) { flags = enc[ep++]; flagBits = 8; }
    switch (flags >> 6) {
      case 0: out.push(enc[ep++]); dp++; break;
      case 1: out.push(enc[ep++] | high); dp++; break;
      case 2: out.push(enc[ep] | (enc[ep + 1] << 8)); ep += 2; dp++; break;
      default: {
        let len = enc[ep++];
        if (len & 0x80) {
          const corr = enc[ep++];
          for (len = (len & 0x7f) + 2; len > 0 && dp < std.length; len--, dp++) out.push(((std[dp] + corr) & 0xff) | high);
        } else {
          for (len += 2; len > 0 && dp < std.length; len--, dp++) out.push(std[dp]);
        }
      }
    }
    flags = (flags << 2) & 0xff;
    flagBits -= 2;
  }
  return String.fromCharCode(...out);
}

/** RAR4: Blöcke mit CRC(2) Typ(1) Flags(2) Größe(2) [Zusatzgröße(4) bei Flag 0x8000]. */
async function scanRar4(blob) {
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

  let pos = 7;
  let mainBlock = null;
  const entries = [];

  while (pos + 7 <= blob.size) {
    let hdr = await readBytes(blob, pos, 4096);
    if (hdr.length < 7) break;
    const type = hdr[2], flags = u16(hdr, 3), headSize = u16(hdr, 5);
    if (headSize < 7 || headSize > 2 * 1024 * 1024) throw new UnsupportedRarError('Ungültiger RAR4-Header');
    if (headSize > hdr.length) hdr = await readBytes(blob, pos, headSize);
    if (hdr.length < headSize) throw new UnsupportedRarError('Abgeschnittener RAR4-Header');
    let dataSize = (flags & 0x8000) ? u32(hdr, 7) : 0;

    if (type === 0x73) {                                       // Hauptheader
      if (flags & 0x01) throw new UnsupportedRarError('Mehrteiliges Archiv (Volumes)');
      if (flags & 0x08) throw new UnsupportedRarError('Solides Archiv: Einzelzugriff nicht möglich');
      if (flags & 0x80) throw new UnsupportedRarError('Verschlüsselte Kopfdaten');
      mainBlock = hdr.slice(0, headSize);
    } else if (type === 0x74) {                                // Dateiheader
      const unpSize = u32(hdr, 11), method = hdr[25], nameLen = u16(hdr, 26);
      let p = 32, size = unpSize;
      if (flags & 0x100) { dataSize += u32(hdr, 32) * 0x100000000; size += u32(hdr, 36) * 0x100000000; p = 40; }
      const name = decodeName4(hdr.subarray(p, p + nameLen), !!(flags & 0x200)).replace(/\\/g, '/');
      if ((flags & 0xe0) !== 0xe0) {                           // keine Verzeichnisse
        if (flags & 0x04) throw new UnsupportedRarError('Verschlüsseltes Archiv');
        if (flags & 0x03) throw new UnsupportedRarError('Datei über mehrere Volumes verteilt');
        if (flags & 0x10) throw new UnsupportedRarError('Solides Archiv: Einzelzugriff nicht möglich');
        entries.push({
          name, size, method: method === 0x30 ? 0 : 3,
          start: pos, dataOffset: pos + headSize, dataSize, end: pos + headSize + dataSize,
        });
      }
    }
    pos += headSize + dataSize;
    if (type === 0x7b) break;
  }

  if (!mainBlock) throw new UnsupportedRarError('Hauptheader fehlt');
  return { entries, mainBlock, fileSize: blob.size, version: 4 };
}

/** Baut ein gültiges RAR5-Archiv aus Signatur + Hauptheader + einem Eintrag + Endblock. Kopiert keine Nutzdaten. */
export function buildMiniRar(blob, scan, entry) {
  const v4 = scan.version === 4;
  return new Blob([
    new Uint8Array(v4 ? SIGNATURE4 : SIGNATURE), scan.mainBlock,
    blob.slice(entry.start, entry.end),
    v4 ? END_BLOCK4 : END_BLOCK,
  ], { type: 'application/x-rar-compressed' });
}
