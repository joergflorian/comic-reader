// Einheitliche Schnittstelle für CBZ/ZIP, CBR (RAR4 und RAR5) und PDF.
//   const comic = await openComic(file);
//   comic.pageCount, comic.format, comic.title
//   const blob = await comic.getPage(i);   // Bild-Blob der Seite i
//   await comic.close();
// Die Datei wird nie komplett gelesen, sondern immer nur Ausschnitte per Blob.slice().

import { scanRar5, buildMiniRar, UnsupportedRarError } from './rar5.js';
import { dlog, now, ms } from './debug.js';

export class UnsupportedComicError extends Error {}

const IMG_RE = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' };
const JUNK_RE = /(^|\/)(__MACOSX(\/|$)|\.[^/.][^/]*(\/|$)|(__proto__|constructor|prototype)(\/|$))/;   // versteckte Dateien (nicht "./" und "../"), Mac-Reste, gefährliche Namen
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const COMICINFO_RE = /(^|\/)ComicInfo\.xml$/i;

/** Wertet eine ComicInfo.xml aus (Standard vieler Comic-Tools): Titel, Serie, Bandnummer, Manga von rechts nach links. */
export function parseComicInfo(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return null;
  const txt = tag => { const n = doc.getElementsByTagName(tag)[0]; return (n && n.textContent.trim()) || null; };
  const num = parseFloat((txt('Number') || '').replace(',', '.'));
  return {
    title: txt('Title'), series: txt('Series'),
    number: Number.isFinite(num) ? num : null,
    manga: /RightToLeft/i.test(txt('Manga') || ''),
  };
}
const titleFromMeta = m => m && (m.title || (m.series ? m.series + (m.number != null ? ' #' + m.number : '') : null));

const mimeOf = name => MIME[name.split('.').pop().toLowerCase()] || 'image/jpeg';
const isPage = name => IMG_RE.test(name) && !JUNK_RE.test(name);
const byName = (a, b) => collator.compare(a.name, b.name);

/** Sammelbände (mehrere Hefte in Unterordnern) bekommen eine Kapitelliste, abgeleitet aus dem Ordnernamen. */
function chaptersOf(pages) {
  const dirOf = name => name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
  const chapters = [];
  let prev = null;
  pages.forEach((p, i) => {
    const dir = dirOf(p.name);
    if (dir !== prev) {
      const last = dir.split('/').pop() || '';
      const title = last.replace(/\.(cbz|cbr|zip|rar)$/i, '').replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s+/g, ' ').trim();
      chapters.push({ title: title || `Teil ${chapters.length + 1}`, start: i });
      prev = dir;
    }
  });
  return chapters.length > 1 ? chapters : [];
}

/** Begrenzt die Zahl gleichzeitiger Aufgaben (RAR-Entpacken startet je einen Worker mit WASM). */
function limiter(max) {
  let running = 0;
  const queue = [];
  const next = () => {
    if (running >= max || !queue.length) return;
    running++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { running--; next(); });
  };
  return fn => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

/** opts.index: zuvor gespeicherter RAR-Index (spart das Einlesen aller Kopfdaten beim erneuten Öffnen). */
export async function openComic(file, opts = {}) {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) return openZip(file);                              // "PK"
  if (head[0] === 0x52 && head[1] === 0x61 && head[2] === 0x72 && head[3] === 0x21) {          // "Rar!"
    if (head[6] === 0x01 || head[6] === 0x00) return openRar5(file, opts);      // RAR5 oder RAR4
    throw new UnsupportedComicError('Unbekannte RAR-Version.');
  }
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return openPdf(file);   // "%PDF"
  throw new UnsupportedComicError('Unbekanntes Dateiformat (erwartet: CBZ, ZIP, CBR oder PDF).');
}

// ---------------------------------------------------------------- ZIP / CBZ
async function openZip(file) {
  const zip = globalThis.zip;
  zip.configure({ useWebWorkers: false });
  const reader = new zip.ZipReader(new zip.BlobReader(file));
  const all = await reader.getEntries();
  const pages = all.filter(e => !e.directory && isPage(e.filename))
                   .map(e => ({ name: e.filename, entry: e }))
                   .sort(byName);
  if (!pages.length) throw new UnsupportedComicError('Im Archiv wurden keine Bilder gefunden.');
  let meta = null;
  const info = all.find(e => COMICINFO_RE.test(e.filename));
  if (info) {
    try { meta = parseComicInfo(await info.getData(new zip.TextWriter())); } catch { /* ComicInfo ist optional */ }
  }
  return {
    format: 'cbz', title: titleFromMeta(meta), readMeta: async () => meta, pageCount: pages.length, chapters: chaptersOf(pages),
    getPage: i => pages[i].entry.getData(new zip.BlobWriter(mimeOf(pages[i].name))),
    close: () => reader.close(),
  };
}

// ---------------------------------------------------------------- RAR5 / CBR
let archiveLib = null;
async function libarchive() {
  if (!archiveLib) {
    const { Archive } = await import('../vendor/libarchive.js');
    Archive.init({ workerUrl: new URL('../vendor/worker-bundle.js', import.meta.url).href });
    archiveLib = Archive;
  }
  return archiveLib;
}

/**
 * Pool dauerhafter libarchive-Reader mit Auftragswarteschlange. Pro Seite wird nur die Mini-RAR ausgetauscht
 * (reader.file = blob; reader.open()), statt jedes Mal einen neuen Worker zu starten (spart auf dem iPad ca. 0,3-0,5 s).
 * Aufträge haben einen Schlüssel (Seitenindex): dringende Aufträge laufen zuerst, wartende lassen sich hochstufen
 * (bump) oder verwerfen (cancel). Nutzt die öffentlichen Felder file/open() des ArchiveReader aus vendor/libarchive.js.
 */
class CancelledError extends Error {}

function readerPool(size) {
  const idle = [];
  const queue = [];          // wartende Aufträge { key, makeBlob, fn, resolve, reject }
  let count = 0;
  let closed = false;

  const pump = () => {
    while (queue.length && !closed && (idle.length || count < size)) start(queue.shift());
  };
  const release = reader => {
    if (closed) reader.close(); else { idle.push(reader); pump(); }
  };
  const discard = reader => {
    count--;
    if (reader) reader.close();
    pump();
  };
  async function start(job) {
    let reader = idle.pop() || null;
    if (!reader) count++;
    try {
      const blob = job.makeBlob();
      if (reader) { reader.file = blob; await reader.open(); }
      else { const Archive = await libarchive(); reader = await Archive.open(blob); }
      const result = await job.fn(reader);
      job.resolve(result);
      release(reader);
    } catch (e) {
      discard(reader);
      job.reject(e);
    }
  }

  return {
    run(key, makeBlob, fn, urgent = false) {
      return new Promise((resolve, reject) => {
        const job = { key, makeBlob, fn, resolve, reject };
        if (urgent) queue.unshift(job); else queue.push(job);
        pump();
      });
    },
    /** Ein noch nicht gestarteter Auftrag wird dringend. */
    bump(key) {
      const i = queue.findIndex(j => j.key === key);
      if (i > 0) queue.unshift(...queue.splice(i, 1));
    },
    /** Ein noch nicht gestarteter Auftrag wird verworfen (laufende lassen sich nicht abbrechen). */
    cancel(key) {
      const i = queue.findIndex(j => j.key === key);
      if (i >= 0) queue.splice(i, 1)[0].reject(new CancelledError('abgebrochen'));
    },
    closeAll() {
      closed = true;
      while (idle.length) idle.pop().close();
      while (queue.length) queue.pop().reject(new CancelledError('geschlossen'));
    },
  };
}

async function openRar5(file, opts) {
  let scan;
  try {
    const t0 = now();
    if (opts.index && opts.index.fileSize === file.size) {
      scan = opts.index;
      dlog(`RAR: Index aus Bibliothek (${scan.entries.length} Einträge)`);
    } else {
      scan = await scanRar5(file);
      dlog(`RAR: Kopfdaten gelesen, ${scan.entries.length} Einträge in ${ms(t0)}`);
    }
  } catch (e) {
    if (e instanceof UnsupportedRarError) {
      throw new UnsupportedComicError(`${e.message}. Bitte mit dem PC-Skript in CBZ umpacken.`);
    }
    throw e;
  }
  const pages = scan.entries.filter(e => isPage(e.name)).sort(byName);
  if (!pages.length) throw new UnsupportedComicError('Im Archiv wurden keine Bilder gefunden.');
  const pool = readerPool(3);
  const infoEntry = scan.entries.find(e => COMICINFO_RE.test(e.name) && e.dataSize < (1 << 20));
  return {
    format: 'cbr', title: null, pageCount: pages.length, chapters: chaptersOf(pages), index: scan,
    async readMeta() {                      // ComicInfo.xml ist klein: bei Bedarf einzeln entpacken
      if (!infoEntry) return null;
      try {
        const blob = infoEntry.method === 0
          ? file.slice(infoEntry.dataOffset, infoEntry.dataOffset + infoEntry.dataSize)
          : await pool.run(-1, () => buildMiniRar(file, scan, infoEntry), async ar => {
            const [first] = await ar.getFilesArray();
            return new Blob([await first.file.extract()]);
          }, true);
        return parseComicInfo(await blob.text());
      } catch { return null; }
    },
    getPage(i, urgent = false) {
      const e = pages[i];
      const type = mimeOf(e.name);
      if (e.method === 0) return Promise.resolve(file.slice(e.dataOffset, e.dataOffset + e.dataSize, type));   // unkomprimiert
      const tStart = now();
      let tOpened = 0, tListed = 0;
      return pool.run(i, () => buildMiniRar(file, scan, e), async ar => {
        tOpened = now();
        const [first] = await ar.getFilesArray();
        tListed = now();
        const f = await first.file.extract();
        const tDone = now();
        dlog(`RAR Seite ${i + 1}: ${(e.size / 1048576).toFixed(1)} MB (gepackt ${(e.dataSize / 1048576).toFixed(1)} MB) bis geöffnet ${Math.round(tOpened - tStart)} ms, Liste ${Math.round(tListed - tOpened)} ms, entpacken ${Math.round(tDone - tListed)} ms, gesamt ${Math.round(tDone - tStart)} ms`);
        return new Blob([f], { type });
      }, urgent);
    },
    prioritize: i => pool.bump(i),
    cancelPage: i => pool.cancel(i),
    close: async () => pool.closeAll(),
  };
}

// ---------------------------------------------------------------- PDF
async function openPdf(file) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

  // Ein Lesefehler (iCloud-Datei offline) wird an die Wartenden gemeldet. pdf.js fragt den Ausschnitt nicht erneut an,
  // deshalb holt ihn die App selbst weiter, bis er da ist oder das Dokument geschlossen wird.
  const waiting = new Set();
  let closed = false;
  const guard = promise => new Promise((resolve, reject) => {
    waiting.add(reject);
    promise.then(resolve, reject).finally(() => waiting.delete(reject));
  });
  class BlobRangeTransport extends pdfjs.PDFDataRangeTransport {
    requestDataRange(begin, end, delay = 1000) {
      file.slice(begin, end).arrayBuffer().then(buf => this.onDataRange(begin, new Uint8Array(buf)), e => {
        dlog(`PDF: Ausschnitt nicht lesbar: ${(e && e.message) || e}`, 'warn');
        for (const reject of waiting) reject(e);
        if (!closed) setTimeout(() => { if (!closed) this.requestDataRange(begin, end, Math.min(delay * 2, 15000)); }, delay);
      });
    }
  }
  const first = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const task = pdfjs.getDocument({
    range: new BlobRangeTransport(file.size, first),
    disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 20,
  });
  let doc;
  try { doc = await guard(task.promise); }
  catch (e) { closed = true; task.destroy().catch(() => {}); throw e; }
  const gate = limiter(1);
  return {
    format: 'pdf', title: null, readMeta: async () => null, pageCount: doc.numPages, chapters: [],
    getPage: i => gate(() => guard((async () => {
      const page = await doc.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      let scale = Math.min(4, Math.max(0.5, 2000 / Math.max(base.width, 1)));        // ca. 2000 px Breite
      const MAX_PIXELS = 12e6;                                                       // iOS-Safari begrenzt die Canvas-Fläche (ca. 16,7 Mio.)
      const area = base.width * base.height * scale * scale;
      if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      try {
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        return await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('PDF-Seite konnte nicht gerendert werden')), 'image/jpeg', 0.9));
      } finally {
        page.cleanup();
        canvas.width = canvas.height = 0;
      }
    })())),
    close: () => { closed = true; return task.destroy(); },
  };
}
