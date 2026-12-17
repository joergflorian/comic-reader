#!/usr/bin/env node
// Packt CBR/RAR-Comics verlustfrei in CBZ um (auch solide Archive und RAR4).
// Die Bilder werden nicht neu komprimiert: die CBZ enthält exakt dieselben Seiten ("store"), nur als ZIP.
// Auf dem iPad laden Seiten aus einer CBZ in ca. 20-50 ms, aus einer CBR dagegen mehrere Sekunden.
//
// Benutzung:
//   node tools/cbr2cbz.mjs <datei.cbr | ordner> [weitere ...] [--out <zielordner>] [--force]
//
// Ohne --out liegt die CBZ neben der CBR. Vorhandene CBZ werden übersprungen (außer mit --force).
// Die Original-CBR wird nie verändert oder gelöscht.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExtractorFromFile } from 'node-unrar-js';
import yazl from 'yazl';

const args = process.argv.slice(2);
const inputs = [];
let outDir = null;
let force = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out') outDir = path.resolve(args[++i] || '');
  else if (args[i] === '--force') force = true;
  else if (args[i] === '-h' || args[i] === '--help') { usage(); process.exit(0); }
  else inputs.push(path.resolve(args[i]));
}
if (!inputs.length) { usage(); process.exit(1); }

function usage() {
  console.log('Benutzung: node tools/cbr2cbz.mjs <datei.cbr | ordner> [weitere ...] [--out <zielordner>] [--force]');
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$)/i;

function findRars(p, found = []) {
  const st = fs.statSync(p);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(p).sort(collator.compare)) findRars(path.join(p, name), found);
  } else if (/\.(cbr|rar)$/i.test(p)) {
    found.push(p);
  }
  return found;
}

function walk(dir, base = dir, found = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, found);
    else found.push({ full, rel: path.relative(base, full).split(path.sep).join('/'), size: fs.statSync(full).size });
  }
  return found;
}

const mb = n => (n / 1048576).toFixed(0);

async function convert(src) {
  const dest = path.join(outDir || path.dirname(src), path.basename(src).replace(/\.(cbr|rar)$/i, '') + '.cbz');
  if (fs.existsSync(dest) && !force) { console.log(`übersprungen (CBZ existiert): ${path.basename(dest)}`); return 'skipped'; }
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  const t0 = Date.now();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cbr2cbz-'));
  const partial = `${dest}.part`;
  try {
    // 1. Entpacken in einen temporären Ordner (das Archiv wird nicht komplett in den Arbeitsspeicher geladen)
    const extractor = await createExtractorFromFile({ filepath: src, targetPath: tmp });
    const { arcHeader, files } = extractor.extract();
    if (arcHeader.flags.headerEncrypted) throw new Error('Archiv ist verschlüsselt');
    let extracted = 0;
    for (const f of files) {
      if (!f.fileHeader.flags.directory) extracted++;
    }

    // 2. Unkomprimiert in eine ZIP-Datei schreiben (yazl wechselt bei Bedarf automatisch auf ZIP64)
    const entries = walk(tmp).filter(e => !JUNK.test(e.rel)).sort((a, b) => collator.compare(a.rel, b.rel));
    if (!entries.length) throw new Error('Keine Dateien im Archiv gefunden');
    const zip = new yazl.ZipFile();
    for (const e of entries) zip.addFile(e.full, e.rel, { compress: false });
    const done = new Promise((resolve, reject) => {
      const out = fs.createWriteStream(partial);
      out.on('finish', resolve);
      out.on('error', reject);
      zip.outputStream.on('error', reject);
      zip.outputStream.pipe(out);
    });
    zip.end();
    await done;
    fs.renameSync(partial, dest);

    const sec = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`fertig: ${path.basename(dest)}  (${extracted} Dateien, ${mb(fs.statSync(src).size)} MB -> ${mb(fs.statSync(dest).size)} MB, ${sec} s)`);
    return 'ok';
  } catch (e) {
    console.error(`FEHLER bei ${path.basename(src)}: ${e && e.message ? e.message : e}`);
    return 'failed';
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(partial, { force: true });
  }
}

const rars = inputs.flatMap(p => findRars(p));
if (!rars.length) { console.error('Keine CBR- oder RAR-Dateien gefunden.'); process.exit(1); }
console.log(`${rars.length} Datei(en) gefunden.`);
const counts = { ok: 0, skipped: 0, failed: 0 };
for (const [i, src] of rars.entries()) {
  console.log(`[${i + 1}/${rars.length}] ${path.basename(src)}`);
  counts[await convert(src)]++;
}
console.log(`\nFertig: ${counts.ok} umgepackt, ${counts.skipped} übersprungen, ${counts.failed} fehlgeschlagen.`);
process.exit(counts.failed ? 2 : 0);
