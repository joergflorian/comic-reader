// Testdaten zur Laufzeit erzeugen: Comic-Dateien gehören nicht ins Repository.
import { deflateSync, crc32 } from 'node:zlib';
import yazl from 'yazl';

const be32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  return Buffer.concat([be32(data.length), body, be32(crc32(body))]);
};

/** Einfarbiges PNG mit dunklem Rahmen innen (damit die Rand-Erkennung nichts abschneidet). */
export function png(width = 200, height = 300, [r, g, b] = [60, 120, 180]) {
  const row = Buffer.alloc(1 + width * 3);
  const raw = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const edge = x < 3 || y < 3 || x >= width - 3 || y >= height - 3 || (x + y) % 17 === 0;
      row.set(edge ? [20, 20, 20] : [r, g, b], 1 + x * 3);
    }
    raw.push(Buffer.from(row));
  }
  const head = Buffer.concat([be32(width), be32(height), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(raw))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** CBZ mit `pages` Seiten; comicInfo (XML-Text) ist optional. */
export function cbz({ pages = 6, comicInfo = null, landscape = [] } = {}) {
  const zip = new yazl.ZipFile();
  for (let i = 0; i < pages; i++) {
    const wide = landscape.includes(i);
    const color = [(40 + i * 37) % 255, (90 + i * 53) % 255, 160];
    zip.addBuffer(png(wide ? 400 : 200, 300, color), `page${String(i + 1).padStart(3, '0')}.png`);
  }
  if (comicInfo) zip.addBuffer(Buffer.from(comicInfo, 'utf8'), 'ComicInfo.xml');
  zip.end();
  return new Promise((resolve, reject) => {
    const parts = [];
    zip.outputStream.on('data', d => parts.push(d)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
  });
}

/** Unkomprimiertes RAR4-Archiv (Methode "store"), wie es viele CBR-Dateien sind. */
export function rar4(files, { mainFlags = 0, fileFlags = 0 } = {}) {
  const head = (type, flags, extra) => {
    const b = Buffer.alloc(7);
    b[2] = type;
    b.writeUInt16LE(flags, 3);
    b.writeUInt16LE(7 + extra.length, 5);
    const all = Buffer.concat([b, extra]);
    all.writeUInt16LE(crc32(all.subarray(2)) & 0xffff, 0);
    return all;
  };
  const parts = [Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]), head(0x73, mainFlags, Buffer.alloc(6))];
  for (const { name, data } of files) {
    const n = Buffer.from(name, 'latin1');
    const x = Buffer.alloc(25);
    x.writeUInt32LE(data.length, 0);      // gepackte Größe
    x.writeUInt32LE(data.length, 4);      // entpackte Größe
    x[8] = 2;                             // Host-OS
    x.writeUInt32LE(crc32(data), 9);
    x.writeUInt32LE(0, 13);               // Zeit
    x[17] = 29;                           // benötigte Version
    x[18] = 0x30;                         // Methode: nicht komprimiert
    x.writeUInt16LE(n.length, 19);
    x.writeUInt32LE(0x20, 21);            // Attribute
    parts.push(head(0x74, 0x8000 | fileFlags, Buffer.concat([x, n])), data);
  }
  parts.push(Buffer.from([0xc4, 0x3d, 0x7b, 0x00, 0x40, 0x07, 0x00]));
  return Buffer.concat(parts);
}

/** Kleines PDF mit einer farbigen Fläche je Seite. `padding` schiebt die Seiten hinter die ersten 64 KB, damit nachgeladen werden muss. */
export function pdf({ pages = 3, padding = 0 } = {}) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = [];
  const rest = [];
  if (padding) rest.push(`<< /Length ${padding} >>\nstream\n${'x'.repeat(padding)}\nendstream`);
  for (let i = 0; i < pages; i++) {
    const content = `0.2 ${((i + 1) / (pages + 1)).toFixed(2)} 0.7 rg 20 20 160 260 re f`;
    const page = 3 + rest.length;
    kids.push(`${page} 0 R`);
    rest.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents ${page + 1} 0 R >>`, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  objects.push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`, ...rest);
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
