// Minimaler RAR5-Leser für Comics: liest nur die Kopfdaten (Blob.slice) und baut für eine einzelne
// Seite ein kleines "Mini-RAR", das libarchive.js entpacken kann. Die große Datei wird nie komplett geladen.
//
// Funktioniert nur bei NICHT soliden Archiven ohne Verschlüsselung und ohne Mehrteil-Volumes.
// Andere Archive (solid, RAR4, ...) meldet scanRar5 als unsupported; dafür gibt es tools/cbr2cbz.mjs.

const SIGNATURE = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];
// Standard-Endblock eines RAR5-Archivs (CRC32, Größe 3, Typ 5, Flags 4, End-Flags 0)
const END_BLOCK = new Uint8Array([0x1d, 0x77, 0x56, 0x51, 0x03, 0x05, 0x04, 0x00]);

const T_MAIN = 1, T_FILE = 2, T_ENCRYPT = 4, T_END = 5;

export class UnsupportedRarError extends Error {}

export function isRar5(head) {
  return SIGNATURE.every((b, i) => head[i] === b);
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

async function readBytes(blob, start, length) {
  return new Uint8Array(await blob.slice(start, Math.min(start + length, blob.size)).arrayBuffer());
}

/**
 * Liest alle Block-Kopfdaten.
 * @returns {{ entries: Array, mainBlock: Uint8Array }}  entries: { name, size, method, start, end, dataOffset, dataSize }
 */
export async function scanRar5(blob) {
  const head = await readBytes(blob, 0, 8);
  if (!isRar5(head)) throw new UnsupportedRarError('Kein RAR5-Archiv (RAR4 wird nicht unterstützt)');

  let pos = 8;
  let mainBlock = null;
  let solid = false;
  const entries = [];

  while (pos < blob.size) {
    const chunk = await readBytes(blob, pos, 4 + 10 + 4096);   // CRC + Größen-Vint + Kopf (meist < 4 KB)
    if (chunk.length < 6) break;
    const [headerSize, afterSize] = readVint(chunk, 4);
    const headerEnd = afterSize + headerSize;                  // relativ zu pos
    let hdr = chunk;
    if (headerEnd > chunk.length) hdr = await readBytes(blob, pos, headerEnd);
    if (hdr.length < headerEnd) throw new UnsupportedRarError('Abgeschnittener RAR-Header');

    let p = afterSize;
    let type, flags, dataSize = 0;
    [type, p] = readVint(hdr, p);
    [flags, p] = readVint(hdr, p);
    if (flags & 0x1) [, p] = readVint(hdr, p);                  // Extra-Bereich (Größe wird nicht gebraucht)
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
  return { entries, mainBlock, fileSize: blob.size };
}

/** Baut ein gültiges RAR5-Archiv aus Signatur + Hauptheader + einem Eintrag + Endblock. Kopiert keine Nutzdaten. */
export function buildMiniRar(blob, scan, entry) {
  return new Blob([
    new Uint8Array(SIGNATURE), scan.mainBlock,
    blob.slice(entry.start, entry.end),
    END_BLOCK,
  ], { type: 'application/x-rar-compressed' });
}
