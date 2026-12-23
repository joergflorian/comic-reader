// Comic-Reader: Anzeige, Gesten (Tippen, Wischen, Pinch-Zoom, Doppeltippen), Doppelseite, Manga-Modus, Kapitel.
//
// Speicher: Es werden nur wenige Seiten gleichzeitig dekodiert gehalten (Safari auf dem iPad hat ein enges Limit).

import { dlog, now, ms } from './debug.js';
import { el, backCloses } from './dom.js';
import { APPLE } from './platform.js';
import { icon } from './icons.js';

const SETTINGS_KEY = 'cr.settings';
const DEFAULTS = { spread: 'auto', rtl: false, fit: 'fill', trim: true };
const HELP_KEY = 'cr.helpSeen';
const FIT_SHORT = { page: 'Ganze Seite', fill: 'Füllen', width: 'Breite' };
const SPREAD_NEXT = { auto: 'on', on: 'off', off: 'auto' };
const SPREAD_LABEL = { auto: 'Auto', on: 'Immer', off: 'Aus' };
const MAX_ZOOM = 8;
const EDGE_ZONE = 0.25;        // Breite der Blätter-Zonen links und rechts; die Mitte (50 %) zeigt die Leisten und zoomt
const MAX_STRETCH = 0.15;      // Modus "Füllen": Seite darf bis zu 15 % breiter gezogen werden, damit die Breite genutzt wird
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ------------------------------------------------------------------ Rand-Analyse
// Findet den einfarbigen Rand einer Seite (weiß, schwarz, Papierton) auf einer verkleinerten Kopie. Gibt Anteile 0..1 zurück,
// die abgeschnitten werden dürfen. Seiten ohne klaren Rand (Bild bis zur Kante, Struktur) bleiben unverändert.
const cropCache = new WeakMap();
const NO_CROP = Object.freeze({ l: 0, t: 0, r: 0, b: 0 });

function analyzeCrop(img) {
  if (cropCache.has(img)) return cropCache.get(img);
  let crop = NO_CROP;
  try {
    const nw = img.naturalWidth, nh = img.naturalHeight;
    if (nw && nh && nh / nw < 3) {                                   // sehr hohe Streifen (Webtoon) nicht anfassen
      const w = 120, h = Math.max(16, Math.round(w * nh / nw));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, w, h);
      const d = g.getImageData(0, 0, w, h).data;
      const px = (x, y) => (y * w + x) * 4;
      const ring = [];
      for (let x = 0; x < w; x++) for (const y of [0, 1, h - 2, h - 1]) ring.push(px(x, y));
      for (let y = 2; y < h - 2; y++) for (const x of [0, 1, w - 2, w - 1]) ring.push(px(x, y));
      const med = c => { const v = ring.map(i => d[i + c]).sort((a, b) => a - b); return v[v.length >> 1]; };
      const bg = [med(0), med(1), med(2)];
      const TOL = 28;
      const isBg = i => Math.abs(d[i] - bg[0]) <= TOL && Math.abs(d[i + 1] - bg[1]) <= TOL && Math.abs(d[i + 2] - bg[2]) <= TOL;
      if (ring.filter(isBg).length / ring.length >= 0.85) {          // Rand muss einheitlich sein
        const rowEmpty = y => { let bad = 0; for (let x = 0; x < w; x++) if (!isBg(px(x, y)) && ++bad > 2) return false; return true; };
        const colEmpty = x => { let bad = 0; for (let y = 0; y < h; y++) if (!isBg(px(x, y)) && ++bad > 3) return false; return true; };
        let t = 0, b = h - 1, l = 0, r = w - 1;
        while (t < h - 1 && rowEmpty(t)) t++;
        while (b > t && rowEmpty(b)) b--;
        while (l < w - 1 && colEmpty(l)) l++;
        while (r > l && colEmpty(r)) r--;
        const pad = 0.012, cap = 0.3;
        const f = v => Math.min(cap, Math.max(0, v));
        let c = { l: f(l / w - pad), t: f(t / h - pad), r: f((w - 1 - r) / w - pad), b: f((h - 1 - b) / h - pad) };
        for (const k of Object.keys(c)) if (c[k] < 0.01) c[k] = 0;
        const kept = (1 - c.l - c.r) * (1 - c.t - c.b);
        if (kept < 0.96 && kept > 0.25) crop = c;                     // nur wenn es sich lohnt
      }
    }
  } catch { crop = NO_CROP; }
  cropCache.set(img, crop);
  return crop;
}

/** Bei Doppelseiten: gleiche Ober-/Unterkante, nur die äußeren Ränder (der Falz bleibt). */
function cropsFor(imgs, order) {
  const own = imgs.map(analyzeCrop);
  if (imgs.length < 2) return own;
  const t = Math.min(...own.map(c => c.t)), b = Math.min(...own.map(c => c.b));
  return imgs.map((_, k) => {
    const visualIndex = order.indexOf(k);
    return { l: visualIndex === 0 ? own[k].l : 0, r: visualIndex === order.length - 1 ? own[k].r : 0, t, b };
  });
}

export class Reader {
  /**
   * @param {HTMLElement} root  Container, wird vom Reader befüllt
   * @param {{onPage?:(page:number,total:number)=>void, onClose?:()=>void}} hooks
   */
  constructor(root, hooks = {}) {
    this.root = root;
    this.hooks = hooks;
    this.defaults = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };   // globale Vorgaben
    this.prefs = {};                 // Überschreibungen für die aktuelle Serie (rtl, fit)
    this.settings = { ...this.defaults };
    this.comic = null;
    this.page = 0;
    this.current = null;        // { pages: number[], imgs: HTMLImageElement[] }
    this.imgCache = new Map();  // Index -> Promise<HTMLImageElement>  (dekodiert: speicherintensiv, nur wenige Seiten)
    this.blobCache = new Map(); // Index -> Promise<Blob>              (komprimiert: klein, darf weiter vorausgeladen werden)
    this.token = 0;
    this.zoom = 1; this.tx = 0; this.ty = 0;
    this.baseScale = 1; this.stretch = 1; this.cw = 1; this.ch = 1;   // stretch: zusätzliche Dehnung nur in der Breite
    this.pointers = new Map();
    this.gesture = null;
    this.lastTap = null;
    this.barTimer = null;
    this.buildDom();
    this.bindEvents();
  }

  // ------------------------------------------------------------------ DOM
  buildDom() {
    const r = this.root;
    r.classList.add('reader');
    r.setAttribute('role', 'region');
    r.setAttribute('aria-label', 'Reader');
    this.stage = el('div', { class: 'stage' });
    this.content = el('div', { class: 'content' });
    this.stage.append(this.content);
    this.spinner = el('div', { class: 'spinner', hidden: '' });
    this.message = el('div', { class: 'page-error', hidden: '' });

    this.titleMain = el('span', { class: 'main' });
    this.titleSub = el('span', { class: 'sub' });
    this.titleEl = el('div', { class: 'title' }, this.titleMain, this.titleSub);
    const iconBtn = (name, label, fn) => el('button', { class: 'tool', type: 'button', 'aria-label': label, title: label, onclick: fn }, icon(name));
    this.topBar = el('header', { class: 'bar top' },
      el('button', { class: 'btn back', type: 'button', 'aria-label': 'Zurück zur Bibliothek', onclick: () => this.close() }, icon('chevron-left'), 'Bibliothek'),
      this.titleEl,
      iconBtn('circle-question-mark', 'Hilfe zur Bedienung', () => this.showHelp()));

    this.slider = el('input', { type: 'range', min: '1', max: '1', value: '1', 'aria-label': 'Seite' });
    this.posEl = el('button', { class: 'pos', type: 'button', 'aria-label': 'Zu Seite springen', onclick: () => this.startJump() });
    this.scrubImg = el('img', { class: 'scrub-img', alt: '', hidden: '' });
    this.scrubText = el('span', { class: 'scrub-text' });
    this.scrub = el('div', { class: 'scrub', hidden: '' }, this.scrubImg, this.scrubText);
    this.scrubCache = new Map();    // Seite -> Vorschau-URL (nur während des Ziehens)
    this.scrubSession = 0;
    this.upd = el('button', { class: 'update-chip', type: 'button', hidden: '' }, icon('refresh-cw'), 'Update');          // neue App-Version bereit
    this.upd.onclick = () => this.hooks.onUpdate && this.hooks.onUpdate();
    this.back = el('button', { class: 'jump-back', type: 'button', hidden: '' });   // "Zurück zu Seite N" nach einem Sprung
    this.wake = null;
    this.nextTab = el('div', { class: 'next-tab', hidden: '' });   // nächster Band am Rand der letzten Seite
    this.barRow = el('div', { class: 'bar-row' }, this.slider, this.posEl);

    // Beschriftete Kacheln: jede zeigt ihren aktuellen Wert und schaltet mit einem Tipp
    const tile = (name, label, fn) => {
      const valueEl = el('span', { class: 't-value' });
      const b = el('button', { class: 'tile', type: 'button', onclick: fn }, icon(name), el('span', { class: 't-text' }, el('span', { class: 't-label' }, label), valueEl));
      b.valueEl = valueEl;
      return b;
    };
    this.tools = {
      grid: tile('layout-grid', 'Übersicht', () => this.openGrid()),
      chapters: tile('list', 'Kapitel', () => this.toggleSheet(!this.sheet.hidden ? false : true)),
      // Anpassen: eine Kachel wie die anderen, jeder Tipp schaltet zur nächsten Anpassung weiter
      fitCycle: Object.assign(tile('maximize', 'Anpassen', () => { const ks = Object.keys(FIT_SHORT), i = ks.indexOf(this.settings.fit || 'fill'); this.setSetting('fit', ks[(i + 1) % ks.length]); }), { className: 'tile fit-cycle' }),
      spread: tile('book-open', 'Doppelseite', () => this.setSetting('spread', SPREAD_NEXT[this.settings.spread] || 'auto')),
      rtl: tile('arrow-left-right', 'Richtung', () => this.setSetting('rtl', !this.settings.rtl)),
      trim: tile('crop', 'Ränder', () => this.setSetting('trim', !this.settings.trim)),
    };
    this.toolRow = el('div', { class: 'tiles' }, ...Object.values(this.tools));
    this.bottomBar = el('footer', { class: 'bar bottom' }, this.barRow, this.toolRow);
    this.help = el('div', { class: 'help', hidden: '', role: 'dialog', 'aria-label': 'Hilfe zur Bedienung', onclick: () => this.hideHelp() });

    // Kapitelliste: kleines Popover über der Kachel, Tippen daneben schließt
    this.sheet = el('div', { class: 'sheet pop-backdrop', hidden: '', onclick: e => { if (e.target === this.sheet) this.toggleSheet(false); } });
    this.sheetBody = el('div', { class: 'sheet-body pop', role: 'listbox', 'aria-label': 'Kapitel' });
    this.sheet.append(this.sheetBody);

    // Ohne Gesten blättern (VoiceOver, Schaltersteuerung): unsichtbare Knöpfe und eine Ansage der Seite
    this.status = el('div', { class: 'sr', role: 'status' });
    const srBtn = (label, fn) => el('button', { class: 'sr sr-btn', type: 'button', onclick: fn }, label);
    r.append(this.status, srBtn('Vorherige Seite', () => this.prev()), srBtn('Nächste Seite', () => this.next()));

    r.append(this.stage, this.spinner, this.message, this.scrub, this.nextTab, this.back, this.upd, this.topBar, this.bottomBar, this.sheet, this.help);
  }

  /** Doppelseite und Ränder gelten überall, Richtung und Anpassung pro Serie. */
  setSetting(key, value) {
    if (key === 'spread' || key === 'trim') {
      this.defaults[key] = value;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.defaults));
    } else {
      this.prefs[key] = value;
      this.hooks.onPrefs && this.hooks.onPrefs({ ...this.prefs });
    }
    this.settings = { ...this.defaults, ...this.prefs };
    this.applySettings();
  }

  refreshTools() {
    const s = this.settings, t = this.tools;
    t.fitCycle.valueEl.textContent = FIT_SHORT[s.fit || 'fill'];
    t.spread.valueEl.textContent = SPREAD_LABEL[s.spread] || 'Auto';
    t.spread.setAttribute('aria-pressed', String(s.spread !== 'off'));
    t.rtl.valueEl.textContent = s.rtl ? 'nach links' : 'nach rechts';
    t.rtl.setAttribute('aria-pressed', String(!!s.rtl));
    t.trim.valueEl.textContent = s.trim ? 'Auto' : 'Original';
    t.trim.setAttribute('aria-pressed', String(!!s.trim));
    t.grid.valueEl.textContent = 'Seiten';
    t.grid.hidden = !this.comic || this.comic.format === 'cbr';
    const has = !!(this.comic && (this.comic.chapters || []).length);
    t.chapters.hidden = !has;
    // Gelber Rahmen nur bei etwas Umgestelltem (aria-pressed bleibt für VoiceOver)
    const changed = { fitCycle: (s.fit || 'fill') !== DEFAULTS.fit, spread: (s.spread || DEFAULTS.spread) !== DEFAULTS.spread, rtl: !!s.rtl, trim: !s.trim };
    for (const [k, on] of Object.entries(changed)) t[k].classList.toggle('changed', on);
    const shown = [t.grid, t.chapters, t.fitCycle, t.spread, t.rtl, t.trim].filter(b => !b.hidden).length;
    t.trim.style.gridColumn = `span ${3 - ((shown - 1) % 3)}`;            // wirkt nur im Dreier-Raster des Handys
    this.refreshChapter();
  }

  /** Aktuelles Kapitel (letztes mit Start <= Seite) in Kachel und Untertitel. */
  chapterIndex() {
    const ch = (this.comic && this.comic.chapters) || [];
    let idx = -1;
    ch.forEach((c, i) => { if (c.start <= this.page) idx = i; });
    return idx;
  }

  refreshChapter() {
    const ch = (this.comic && this.comic.chapters) || [];
    const i = this.chapterIndex();
    this.tools.chapters.valueEl.textContent = ch.length ? `${Math.max(i, 0) + 1} von ${ch.length}` : '';
    this.titleSub.textContent = [this.volume, i >= 0 ? ch[i].title : ''].filter(Boolean).join(' · ');
    this.titleSub.hidden = !this.titleSub.textContent;
  }

  // ------------------------------------------------------------------ Hilfe
  showHelp(short = false) {      // beim allerersten Lesen nur das Nötige, über „?“ alles
    this.hideEnd();                                   // die Karte "Nächster Band" schiene sonst durch die Hilfe
    const rtl = this.settings.rtl;
    const zone = (title, text) => el('div', { class: 'help-zone' }, el('strong', {}, title), el('span', {}, text));
    const item = (name, text) => el('div', { class: 'help-item' }, icon(name), el('span', {}, text));
    const hasGrid = this.comic && this.comic.format !== 'cbr';
    this.help.replaceChildren(
      el('h2', {}, 'So bedienst du den Reader'),
      el('div', { class: 'help-zones' },
        zone(rtl ? 'Weiter' : 'Zurück', 'Tippen blättert'),
        zone('Mitte', 'Einmal tippen: Leisten ein oder aus. Doppelt tippen: zoomen.'),
        zone(rtl ? 'Zurück' : 'Weiter', 'Tippen blättert')),
      short ? el('p', { class: 'help-new' }, 'Auf der letzten Seite noch einmal tippen: der nächste Band. Alles Weitere unter „?“.') : el('div', { class: 'help-list' },
        el('h3', {}, 'Gesten'),
        item('arrow-left-right', 'Nach links oder rechts wischen blättert'),
        item('maximize-2', 'Doppelt tippen: Ganze Seite → Breite → 2,5× → zurück'),
        item('scaling', 'Zwei Finger zoomen, ein Finger verschiebt. Vergrößert scrollt Tippen am Rand erst weiter'),
        item('chevron-down', 'Lang nach unten wischen: zurück zur Bibliothek'),
        item('hash', 'Auf „12 / 48“ tippen: Seitenzahl eintippen und springen'),
        item('chevron-right', 'Auf der letzten Seite noch einmal tippen: der nächste Band'),
        el('h3', {}, 'Untere Leiste'),
        hasGrid ? item('layout-grid', 'Übersicht: alle Seiten als Vorschaubilder') : null,
        item('list', 'Kapitel: Liste zum Springen'),
        item('maximize', 'Anpassen: Füllen (Standard, die Seite bleibt ganz sichtbar, bis 15 % gestreckt), Ganze Seite oder Breite. Gilt für die Serie'),
        item('book-open', 'Doppelseite: Auto zeigt zwei Seiten nur im Querformat'),
        item('arrow-left-right', 'Richtung: nach links für Manga. Gilt für die Serie'),
        item('crop', 'Ränder: weiße oder schwarze Ränder abschneiden')),
      el('button', { class: 'btn primary', type: 'button' }, 'Verstanden'));
    this.help.hidden = false;
    this.releaseHelp?.();
    this.releaseHelp = backCloses(() => this.hideHelp());
    this.help.setAttribute('tabindex', '-1');
    this.help.focus({ preventScroll: true });
    this.setBars(false);
    clearTimeout(this.barTimer);
  }

  hideHelp() {
    if (this.help.hidden) return;
    this.help.hidden = true;
    this.releaseHelp?.();
    try { localStorage.setItem(HELP_KEY, '1'); } catch { /* ignorieren */ }
  }

  /** Kapitelliste als Popover direkt über der Kapitel-Kachel. */
  toggleSheet(open) {
    this.sheet.hidden = !open;
    this.releaseSheet?.();
    this.releaseSheet = open ? backCloses(() => this.toggleSheet(false)) : null;
    if (!open) return;
    clearTimeout(this.barTimer);
    const chapters = this.comic.chapters || [];
    const cur = this.chapterIndex();
    this.sheetBody.replaceChildren(...chapters.map((c, i) => el('button', {
      class: 'chapter', type: 'button', role: 'option', 'aria-selected': String(i === cur),
      onclick: () => { this.toggleSheet(false); this.show(c.start); },
    }, el('span', { class: 'ck' }, i === cur ? icon('check') : null), el('span', { class: 'ct' }, c.title), el('span', { class: 'muted' }, `S. ${c.start + 1}`))));
    const r = this.tools.chapters.getBoundingClientRect(), vw = this.root.clientWidth, vh = this.root.clientHeight;
    const w = Math.min(340, vw - 24);
    this.sheetBody.style.width = w + 'px';
    this.sheetBody.style.left = Math.max(12, Math.min(r.left, vw - w - 12)) + 'px';
    this.sheetBody.style.bottom = (vh - r.top + 8) + 'px';
    this.sheetBody.style.maxHeight = Math.max(160, r.top - 80) + 'px';
    const curEl = this.sheetBody.querySelector('[aria-selected="true"]');
    if (curEl) curEl.scrollIntoView({ block: 'center' });
  }

  // ------------------------------------------------------------------ Öffnen / Schließen
  clearCaches() {
    for (const p of this.imgCache.values()) p.then(img => URL.revokeObjectURL(img.dataset.url), () => {});
    this.imgCache.clear();
    this.blobCache.clear();
  }

  async open(comic, { title = '', volume = '', startPage = 0, prefs = {} } = {}) {
    this.clearCaches();
    this.closeGrid && this.closeGrid();
    clearTimeout(this.barTimer);
    this.current = null;
    this.failedAt = null;
    this.page = startPage;
    this.pointers.clear();
    this.gesture = null;
    this.token++;
    this.comic = comic;
    this.prefs = { ...prefs };
    this.settings = { ...this.defaults, ...this.prefs };
    this.titleMain.textContent = title;
    this.volume = volume;
    this.slider.max = String(comic.pageCount);
    this.root.hidden = false;
    document.documentElement.classList.add('reading');     // Hintergrund hinter dem Reader schwarz (iOS: Streifen unter der Home-Leiste)
    this.toggleSheet(false);
    this.hideEnd();
    this.hideBack();
    this.wakeFailed = false;
    this.keepAwake();
    this.setBars(true);
    this.applyDirection();
    this.refreshTools();
    await this.show(clamp(startPage, 0, comic.pageCount - 1));
    if (this.comic !== comic) return;                                   // inzwischen geschlossen oder ein anderer Band geöffnet
    if (!localStorage.getItem(HELP_KEY)) this.showHelp(true);               // beim allerersten Lesen die Bedienung zeigen
    else this.barTimer = setTimeout(() => this.setBars(false), 2500);
  }

  async close() {
    const comic = this.comic;
    this.token++;
    this.comic = null;
    this.current = null;
    this.closeGrid && this.closeGrid();
    this.toggleSheet(false);
    clearTimeout(this.barTimer);
    this.content.replaceChildren();
    this.clearCaches();
    this.hideEnd();
    this.hideHelp();
    this.hideBack();
    this.allowSleep();
    this.root.hidden = true;
    document.documentElement.classList.remove('reading');
    this.hooks.onClose && this.hooks.onClose();
    if (comic) { try { await comic.close(); } catch { /* ignorieren */ } }
  }

  // ------------------------------------------------------------------ Seiten laden
  /** urgent = wird jetzt gebraucht (nicht nur vorgeladen); bei bereits vorbestellten Seiten rückt der Auftrag nach vorn. */
  image(i, urgent = false) {
    let p = this.imgCache.get(i);
    if (p && urgent) this.blob(i, true);
    if (!p) {
      p = this.loadImage(i, urgent);
      this.imgCache.set(i, p);
      p.then(img => { if (this.imgCache.get(i) !== p) URL.revokeObjectURL(img.dataset.url); }, () => { if (this.imgCache.get(i) === p) this.imgCache.delete(i); });
    }
    return p;
  }

  /** Komprimierte Seitendaten; urgent = wird jetzt gebraucht (überholt wartende Vorladeaufträge). */
  blob(i, urgent = false) {
    let p = this.blobCache.get(i);
    if (!p) {
      p = this.comic.getPage(i, urgent);
      this.blobCache.set(i, p);
      p.catch(() => { if (this.blobCache.get(i) === p) this.blobCache.delete(i); });
    } else if (urgent && this.comic.prioritize) {
      this.comic.prioritize(i);                      // war schon vorbestellt: in der Warteschlange nach vorn
    }
    return p;
  }

  async loadImage(i, urgent) {
    const blob = await this.blob(i, urgent);
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.draggable = false;
    img.src = url;
    img.dataset.url = url;
    try {
      await img.decode();
    } catch {
      await new Promise((res, rej) => {
        if (img.complete) return img.naturalWidth ? res() : rej(new Error('Bild nicht lesbar'));      // defekt: sofort melden, nicht auf Ereignisse warten
        img.onload = res;
        img.onerror = () => rej(new Error('Bild nicht lesbar'));
      }).catch(e => { URL.revokeObjectURL(url); throw e; });
    }
    return img;
  }

  /** Wie viele Seiten im Hintergrund vorausgeladen werden: langsame Formate (CBR) weiter, schnelle (CBZ) knapper. */
  get ahead() { return this.comic && this.comic.format === 'cbr' ? 5 : 3; }

  /** Behält nur Seiten in der Nähe der aktuellen; alles andere wird freigegeben bzw. nicht mehr entpackt. */
  trim(center) {
    for (const [i, p] of this.imgCache) {
      if (i < center - 1 || i > center + 3) {
        this.imgCache.delete(i);
        p.then(img => URL.revokeObjectURL(img.dataset.url), () => {});
      }
    }
    for (const i of this.blobCache.keys()) {
      if (i < center - 2 || i > center + this.ahead + 2) {
        this.blobCache.delete(i);
        if (this.comic.cancelPage) this.comic.cancelPage(i);   // noch wartende Entpack-Aufträge verwerfen
      }
    }
  }

  /** Lädt nach der aktuellen Seite im Hintergrund weiter: die nächsten 2 dekodiert, weiter entfernte nur als Daten. */
  prefetch(next) {
    const total = this.comic.pageCount;
    for (let k = 0; k < this.ahead; k++) {
      const i = next + k;
      if (i >= total) break;
      (k < 2 ? this.image(i) : this.blob(i)).catch(() => {});
    }
  }

  wantsSpread() {
    const { spread } = this.settings;
    if (spread === 'off') return false;
    if (spread === 'on') return true;
    return this.stage.clientWidth > this.stage.clientHeight * 1.15;
  }

  // ------------------------------------------------------------------ Anzeigen
  async show(p, { single = false, atEnd = false, keep = false } = {}) {
    if (!this.comic) return;
    const total = this.comic.pageCount;
    p = clamp(p, 0, total - 1);
    const token = ++this.token;
    const slow = setTimeout(() => { if (token === this.token) this.spinner.hidden = false; }, 200);
    let hinted = false;
    const hint = setTimeout(() => {                              // iCloud-Dateien werden beim ersten Zugriff erst geladen
      if (token !== this.token) return;
      hinted = true;
      this.message.textContent = `Wird geladen … bei Dateien aus ${APPLE ? 'iCloud' : 'der Cloud'} kann das dauern.`;
      this.message.onclick = null;
      this.message.hidden = false;
    }, 3500);
    this.message.hidden = true;
    this.hideEnd();
    const tShow = now();
    try {
      const wantPair = !single && p > 0 && p + 1 < total && this.wantsSpread();
      const wanted = wantPair ? [p, p + 1] : [p];
      let imgs = await Promise.all(wanted.map(i => this.image(i, true)));
      if (token !== this.token) return;
      dlog(`Anzeigen Seite ${wanted.map(i => i + 1).join('+')}: ${ms(tShow)} (inkl. Laden und Dekodieren)`);
      let pages = wanted;
      if (wantPair && imgs.some(im => im.naturalWidth > im.naturalHeight)) { pages = [p]; imgs = [imgs[0]]; }   // Breite Seite allein
      this.current = { pages, imgs };
      this.page = p;
      this.failedAt = null;
      // Beim Umblättern bleibt ein eingestellter Zoom erhalten (Seite beginnt in der Leseecke, beim Zurückblättern am Ende)
      const keepZoom = keep && this.zoom > 1.05;
      if (!keepZoom) this.zoom = 1;
      this.tx = 0; this.ty = 0;
      this.layout();
      if (atEnd) this.jumpToEnd();
      else if (keepZoom) this.jumpToStart();
      this.updateChrome();
      this.hooks.onPage && this.hooks.onPage(p, p + pages.length - 1);
      if (this.comic) this.keepAwake();                     // setzt auch den Leerlauf-Zähler zurück
      this.trim(p);
      this.prefetch(p + pages.length);
    } catch (e) {
      if (token !== this.token) return;
      if (!single && !atEnd && p > 0 && this.wantsSpread()) return this.show(p, { single: true, keep });     // eine Seite des Paars defekt: Seiten einzeln versuchen
      this.failedAt = p;
      this.message.textContent = `Seite ${p + 1} konnte nicht geladen werden: ${e && e.message ? e.message : e}. Antippen zum Wiederholen.`;
      this.message.hidden = false;
      this.message.onclick = () => this.show(p, { single });
    } finally {
      clearTimeout(slow);
      clearTimeout(hint);
      if (hinted && token === this.token && this.message.textContent.startsWith('Wird geladen')) this.message.hidden = true;
      if (token === this.token) this.spinner.hidden = true;
    }
  }

  layout() {
    if (!this.current) return;
    const { imgs } = this.current;
    const H = 1000;
    const widths = imgs.map(im => im.naturalWidth * H / im.naturalHeight);
    const order = imgs.map((_, k) => k);
    if (this.settings.rtl) order.reverse();
    const crops = this.settings.trim ? cropsFor(imgs, order) : imgs.map(() => ({ l: 0, t: 0, r: 0, b: 0 }));
    let x = 0, boxH = H;
    this.content.replaceChildren();
    for (const k of order) {
      const im = imgs[k], c = crops[k];
      im.alt = `Seite ${this.current.pages[k] + 1} von ${this.comic.pageCount}`;
      const bw = widths[k] * (1 - c.l - c.r);
      boxH = H * (1 - c.t - c.b);
      im.style.cssText = `left:${-c.l * widths[k]}px;top:${-c.t * H}px;width:${widths[k]}px;height:${H}px`;
      this.content.append(el('div', { class: 'crop', style: `left:${x}px;top:0;width:${bw}px;height:${boxH}px` }, im));
      x += bw;
    }
    this.cw = x; this.ch = boxH;
    this.content.style.width = `${this.cw}px`;
    this.content.style.height = `${this.ch}px`;
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight;
    const fitW = SW / this.cw, fitH = SH / this.ch;
    const fit = this.settings.fit || 'fill';
    this.baseScale = fit === 'width' ? fitW : Math.min(fitW, fitH);
    // Füllen: Die ganze Seite bleibt sichtbar (Höhe passt), die Breite wird leicht gestreckt, soweit nötig und erlaubt.
    this.stretch = fit === 'fill' && fitW > fitH ? Math.min(1 + MAX_STRETCH, fitW / fitH) : 1;
    this.apply();
  }

  apply() {
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight;
    const s = this.baseScale * this.zoom, sx = s * this.stretch;
    const w = this.cw * sx, h = this.ch * s;
    this.tx = w <= SW ? (SW - w) / 2 : clamp(this.tx, SW - w, 0);
    this.ty = h <= SH ? (SH - h) / 2 : clamp(this.ty, SH - h, 0);
    this.content.style.transform = `translate3d(${this.tx}px,${this.ty}px,0) scale(${sx},${s})`;
  }

  zoomAt(newZoom, cx, cy) {
    newZoom = clamp(newZoom, 1, MAX_ZOOM);
    if (newZoom > 1.05) this.setBars(false);
    const ratio = newZoom / this.zoom;
    this.tx = cx - (cx - this.tx) * ratio;
    this.ty = cy - (cy - this.ty) * ratio;
    this.zoom = newZoom;
    this.apply();
  }

  /** Doppeltippen wechselt: Ganze Seite → Breite füllen (falls das etwas bringt) → 2,5× → zurück. */
  nextZoomLevel() {
    const widthZoom = (this.stage.clientWidth / (this.cw * this.stretch)) / this.baseScale;
    const levels = [1];
    if (widthZoom > 1.12) levels.push(widthZoom);
    levels.push(Math.max(2.5, levels[levels.length - 1] * 1.6));
    return levels.find(l => l > this.zoom * 1.05) || 1;
  }

  /** Ist der Inhalt in einer Richtung größer als die Bühne (Zoom oder Anpassung "Breite")? */
  scrollable() {
    const s = this.baseScale * this.zoom;
    return { x: this.cw * s * this.stretch > this.stage.clientWidth + 1, y: this.ch * s > this.stage.clientHeight + 1 };
  }

  /** Verschiebt mit Animation (nur für Tipp-Schritte, nicht beim Ziehen). */
  animateTo(tx, ty) {
    this.tx = tx; this.ty = ty;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduce) {
      this.content.style.transition = 'transform .22s ease';
      clearTimeout(this.animTimer);
      this.animTimer = setTimeout(() => { this.content.style.transition = ''; }, 260);
    }
    this.apply();
  }

  /**
   * Tippen an den Rand bei vergrößerter Seite oder Breiten-Anpassung: zuerst in die Richtung weiterschieben
   * (Z-Reihenfolge: erst quer, dann eine Zeile weiter), erst am Ende der Seite wird umgeblättert.
   * @returns {boolean} true, wenn verschoben wurde
   */
  scrollStep(visual) {
    const sc = this.scrollable();
    if (!sc.x && !sc.y) return false;
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight;
    const k = this.baseScale * this.zoom;
    const minX = Math.min(0, SW - this.cw * k * this.stretch), minY = Math.min(0, SH - this.ch * k);
    const rtl = this.settings.rtl;
    const forward = (visual === 'right') !== rtl;
    const eps = 2;
    let { tx, ty } = this;
    if (sc.x) {
      const dir = visual === 'right' ? -1 : 1;                 // Inhalt wandert entgegen der Blickrichtung
      if (dir < 0 ? tx > minX + eps : tx < -eps) return this.animateTo(clamp(tx + dir * 0.8 * SW, minX, 0), ty), true;
    }
    if (sc.y && (forward ? ty > minY + eps : ty < -eps)) {
      ty = clamp(ty + (forward ? -0.85 : 0.85) * SH, minY, 0);
      if (sc.x) tx = (forward !== rtl) ? 0 : minX;             // neue Zeile beginnt auf der Leseseite
      return this.animateTo(tx, ty), true;
    }
    return false;
  }

  /** Nach dem Umblättern bei erhaltenem Zoom an den Anfang der Seite (links oben, bei Manga rechts oben). */
  jumpToStart() {
    const SW = this.stage.clientWidth, k = this.baseScale * this.zoom;
    this.ty = 0;
    this.tx = this.settings.rtl ? Math.min(0, SW - this.cw * k * this.stretch) : 0;
    this.apply();
  }

  /** Nach dem Zurückblättern ans Ende der vorherigen Seite springen (bei Breiten-Anpassung/Zoom). */
  jumpToEnd() {
    const sc = this.scrollable();
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight, k = this.baseScale * this.zoom;
    if (sc.y) this.ty = Math.min(0, SH - this.ch * k);
    if (sc.x) this.tx = this.settings.rtl ? 0 : Math.min(0, SW - this.cw * k * this.stretch);
    this.apply();
  }

  updateChrome() {
    const n = this.comic.pageCount;
    const first = this.page + 1;
    const last = this.page + this.current.pages.length;
    this.slider.value = String(first);
    this.posEl.textContent = first === last ? `${first} / ${n}` : `${first}–${last} / ${n}`;
    this.status.textContent = `Seite ${first === last ? first : `${first} und ${last}`} von ${n}`;
    this.refreshChapter();
  }

  /** Tippen auf "12 / 48": Seitenzahl eintippen und springen. */
  startJump() {
    if (!this.comic) return;
    clearTimeout(this.barTimer);
    const n = this.comic.pageCount;
    const input = el('input', { class: 'jump', type: 'number', inputmode: 'numeric', min: '1', max: String(n), value: String(this.page + 1), 'aria-label': `Zu Seite springen (1 bis ${n})` });
    this.posEl.hidden = true;
    this.barRow.append(input);
    input.focus();
    input.select();
    const finish = go => {
      if (!input.isConnected) return;
      const v = parseInt(input.value, 10);
      input.remove();
      this.posEl.hidden = false;
      if (go && v >= 1) { this.markJump(this.page, Math.min(v, n) - 1); this.show(Math.min(v, n) - 1); }
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(false));
  }

  /** Miniaturen aller Seiten (nur CBZ/PDF; bei CBR wäre das Entpacken zu teuer). Lädt nur sichtbare Seiten. */
  openGrid() {
    const n = this.comic.pageCount;
    const urls = new Map();
    const overlay = el('div', { class: 'grid-overlay' });
    let closed = false;
    let release = () => {};
    const closeGrid = () => {
      release();
      closed = true; queue.length = 0;
      io.disconnect(); for (const u of urls.values()) URL.revokeObjectURL(u); overlay.remove();
      if (this.closeGrid === closeGrid) this.closeGrid = null;
    };
    this.closeGrid = closeGrid;
    release = backCloses(closeGrid);
    const list = el('div', { class: 'thumbs' });
    overlay.append(el('div', { class: 'grid-head' }, el('h2', {}, 'Seiten'), el('button', { class: 'btn', type: 'button', onclick: closeGrid }, 'Schließen')), list);

    let busy = 0; const queue = [];
    const pump = () => {
      while (busy < 2 && queue.length) {
        const [i, cell] = queue.pop();                   // zuletzt sichtbar gewordene Zelle zuerst
        if (!cell.isConnected) continue;
        busy++;
        this.thumb(i).then(url => { if (closed) { URL.revokeObjectURL(url); return; } urls.set(i, url); cell.replaceChildren(el('img', { src: url, alt: '' }), el('span', {}, String(i + 1))); })
          .catch(() => { cell.classList.add('failed'); })
          .finally(() => { busy--; pump(); });
      }
    };
    const io = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        queue.push([Number(en.target.dataset.i), en.target]);
      }
      pump();
    }, { root: overlay, rootMargin: '200px' });

    for (let i = 0; i < n; i++) {
      const cell = el('button', { class: 'thumb' + (i === this.page ? ' current' : ''), type: 'button', 'data-i': String(i), 'aria-label': `Seite ${i + 1}`,
        onclick: () => { closeGrid(); this.markJump(this.page, i); this.show(i); } }, el('span', {}, String(i + 1)));
      list.append(cell);
      io.observe(cell);
    }
    this.root.append(overlay);
    list.children[this.page] && list.children[this.page].scrollIntoView({ block: 'center' });
  }

  /**
   * Beim Ziehen am Schieber: Bleibt der Finger kurz auf einer Seite stehen, zeigt das Feld die Seite selbst (nicht nur die Nummer).
   * Es wird immer nur eine Vorschau gleichzeitig geladen, veraltete werden verworfen.
   */
  scrubPreview(i) {
    this.scrubWant = i;
    clearTimeout(this.scrubTimer);
    const have = this.scrubCache.get(i);
    if (have) { this.scrubShow(have); return; }
    this.scrubImg.classList.add('stale');                       // zeigt noch die vorige Seite, bis die neue da ist
    this.scrubTimer = setTimeout(() => this.scrubLoad(), 200);
  }

  async scrubLoad() {
    if (this.scrubBusy) return;                                  // läuft schon eine: danach wird die neueste geholt
    this.scrubBusy = true;
    const comic = this.comic, session = this.scrubSession;
    const alive = () => session === this.scrubSession && comic === this.comic && !this.scrub.hidden;
    try {
      while (alive()) {
        const i = this.scrubWant;
        if (!this.scrubCache.has(i)) {
          let url = null;
          try { url = await this.thumb(i, 520); } catch { /* keine Vorschau, die Nummer bleibt */ }
          if (!url) break;
          if (!alive()) { URL.revokeObjectURL(url); break; }
          this.scrubCache.set(i, url);
          if (this.scrubCache.size > 12) { const [k, u] = this.scrubCache.entries().next().value; URL.revokeObjectURL(u); this.scrubCache.delete(k); }
        }
        if (i === this.scrubWant) { this.scrubShow(this.scrubCache.get(i)); break; }
      }
    } finally { this.scrubBusy = false; }
  }

  scrubShow(url) { this.scrubImg.src = url; this.scrubImg.hidden = false; this.scrubImg.classList.remove('stale'); }

  scrubEnd() {
    this.scrubSession++;
    clearTimeout(this.scrubTimer);
    this.scrub.hidden = true;
    this.scrubImg.hidden = true;
    this.scrubImg.removeAttribute('src');
    for (const u of this.scrubCache.values()) URL.revokeObjectURL(u);
    this.scrubCache.clear();
  }

  thumb(i, w = 220) { return pageThumb(this.comic, i, w); }

  applyDirection() { this.slider.style.direction = this.settings.rtl ? 'rtl' : 'ltr'; }

  applySettings() {
    this.applyDirection();
    this.refreshTools();
    if (this.comic) this.show(this.page);
  }

  // ------------------------------------------------------------------ Rücksprung nach einem Sprung
  /** Nach einem Sprung um mehr als 2 Seiten (Schieber, Seitenzahl, Übersicht) kurz "Zurück zu Seite N" anbieten. */
  markJump(from, to) {
    if (from == null || !this.comic || Math.abs(to - from) < 3) return;
    this.back.replaceChildren(icon('undo-2'), `Seite ${from + 1}`);
    this.back.setAttribute('aria-label', `Zurück zu Seite ${from + 1}`);
    this.back.onclick = () => { this.hideBack(); this.show(from); };
    this.back.hidden = false;
    clearTimeout(this.backTimer);
    this.backTimer = setTimeout(() => this.hideBack(), 10000);
  }

  hideBack() { clearTimeout(this.backTimer); this.back.hidden = true; }

  /** Die App meldet, dass eine neue Version bereit ist: Chip im Reader zeigen. */
  setUpdate(on) { this.upd.hidden = !on; this.upd.setAttribute('aria-label', 'Neue Version installieren'); }

  // ------------------------------------------------------------------ Bildschirm anlassen beim Lesen
  /** Hält den Bildschirm beim Lesen an. Nach 20 Minuten ohne Umblättern oder Tippen wird wieder freigegeben (Akku). */
  async keepAwake() {
    this.wakeIdle();
    if (!navigator.wakeLock || this.wake || this.wakePending || this.wakeFailed || !this.comic || document.hidden) return;
    this.wakePending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!this.comic) { lock.release().catch(() => {}); return; }
      this.wake = lock;
      lock.addEventListener('release', () => { if (this.wake === lock) this.wake = null; });
      dlog('Bildschirm bleibt beim Lesen an');
    } catch (e) { this.wakeFailed = true; dlog('Bildschirm anlassen beim Lesen nicht möglich: ' + ((e && e.message) || e), 'warn'); }
    finally { this.wakePending = false; }
  }

  allowSleep() {
    clearTimeout(this.wakeTimer);
    if (this.wake) { this.wake.release().catch(() => {}); this.wake = null; }
  }

  wakeIdle() {
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => { if (this.wake) dlog('Bildschirm darf wieder ausgehen (20 Minuten ohne Eingabe)'); this.allowSleep(); }, 20 * 60 * 1000);
  }

  // ------------------------------------------------------------------ Navigation
  next() {
    if (!this.current) { if (this.comic && this.failedAt != null) this.show(this.failedAt + 1, { single: true }); return; }
    let target = this.page + this.current.pages.length;
    if (target === this.failedAt) target++;                       // defekte Seite überspringen statt immer wieder zu laden
    if (target >= this.comic.pageCount) return this.showEnd();
    this.show(target, { keep: true });
  }

  async prev() {
    if (!this.current) return;
    let t = this.page - 1;
    if (t === this.failedAt) t--;
    if (t < 0) return this.flash('Erste Seite');
    if (t >= 1 && this.wantsSpread()) {
      try {
        const [a, b] = await Promise.all([this.image(t - 1, true), this.image(t, true)]);
        if (t - 1 >= 1 && a.naturalWidth <= a.naturalHeight && b.naturalWidth <= b.naturalHeight) return this.show(t - 1, { keep: true, atEnd: true });
      } catch { /* dann einzeln */ }
      return this.show(t, { single: true, atEnd: true, keep: true });
    }
    this.show(t, { single: true, atEnd: true, keep: true });
  }

  /** Visuelle Richtung -> Seitenrichtung (bei Manga vertauscht). */
  turn(visual) { (visual === 'right') !== this.settings.rtl ? this.next() : this.prev(); }

  flash(text) {
    this.message.textContent = text;
    this.message.hidden = false;
    this.message.onclick = null;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.message.hidden = true; }, Math.max(1200, text.length * 55));
  }

  /** Weiter auf der letzten Seite: kein Dialog in der Mitte, nur die Randkarte zeigen und kurz hervorheben. */
  showEnd() {
    this.updateNext();
    this.nextTab.classList.remove('pulse'); void this.nextTab.offsetWidth; this.nextTab.classList.add('pulse');
  }

  hideEnd() { this.nextTab.hidden = true; }

  /** Auf der letzten Seite: Randkarte (bei Manga links) mit dem nächsten Band (Cover, Kurztitel) und dem Knopf "Bibliothek". Ohne nächsten Band nur der Knopf. */
  updateNext() {
    const t = this.nextTab;
    const last = this.comic && this.current && this.page + this.current.pages.length >= this.comic.pageCount;
    if (!last) { t.hidden = true; return; }
    const info = this.hooks.onEnd ? this.hooks.onEnd() : null;
    t.className = 'next-tab' + (this.settings.rtl ? ' left' : '') + (info ? (info.linked ? '' : ' offline') : ' only-lib');
    const lib = el('button', { class: 'nt-lib', type: 'button', onclick: () => this.close() }, icon('chevron-left'), 'Bibliothek');
    if (!info) { t.replaceChildren(el('span', { class: 'nt-hint nt-end' }, 'Ende'), lib); t.hidden = false; return; }
    const card = el('button', {
      class: 'nt-card', type: 'button',
      'aria-label': info.linked ? `Weiter mit ${info.title}` : `Nächster Band ${info.title} ist nicht verbunden`,
      onclick: () => {
        if (info.linked) { this.hideEnd(); this.hooks.onNext && this.hooks.onNext(); }
        else this.flash('Der nächste Band ist nicht verbunden. In der Bibliothek den Ordner verbinden.');
      },
    },
    info.cover ? el('img', { src: info.cover, alt: '' }) : el('span', { class: 'nt-ph', 'aria-hidden': 'true' }),
    el('span', { class: 'nt-title' }, info.short || info.title),
    info.linked ? null : el('span', { class: 'nt-hint' }, 'nicht verbunden'));
    t.replaceChildren(el('span', { class: 'nt-head' }, 'Nächster Band'), card, ...(info.linked ? [] : [lib]));   // „Bibliothek“ steht schon oben links
    t.hidden = false;
  }

  setBars(visible) {
    this.root.classList.toggle('bars-hidden', !visible);
  }

  toggleBars() {
    clearTimeout(this.barTimer);
    this.setBars(this.root.classList.contains('bars-hidden'));
  }

  // ------------------------------------------------------------------ Eingabe
  bindEvents() {
    const st = this.stage;
    st.addEventListener('pointerdown', e => this.onDown(e));
    st.addEventListener('pointermove', e => this.onMove(e));
    st.addEventListener('pointerup', e => this.onUp(e));
    st.addEventListener('pointercancel', e => this.onUp(e, true));
    st.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    st.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.comic && !this.root.hidden) this.keepAwake(); });
    // Safari-eigenes Seiten-Zoomen verhindern
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) st.addEventListener(t, e => e.preventDefault());

    this.slider.addEventListener('input', () => {
      if (this.dragFrom == null) this.dragFrom = this.page;
      const text = `${this.slider.value} / ${this.comic ? this.comic.pageCount : ''}`;
      this.posEl.textContent = text;
      this.scrubText.textContent = text;
      this.scrub.hidden = false;
      this.scrubPreview(Number(this.slider.value) - 1);
    });
    this.slider.addEventListener('change', () => {
      const from = this.dragFrom, to = Number(this.slider.value) - 1;
      this.dragFrom = null;
      this.scrubEnd();
      this.markJump(from, to);
      this.show(to, { single: false });
    });

    addEventListener('keydown', e => {
      if (!this.comic || this.root.hidden || (e.target && e.target.type === 'number')) return;
      if (!this.sheet.hidden) { if (e.key === 'Escape') this.toggleSheet(false); return; }   // Kapitelliste offen
      if (this.closeGrid) { if (e.key === 'Escape') this.closeGrid(); return; }               // Seitenübersicht offen: Tasten gehören ihr
      const tag = e.target && e.target.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT') { if (e.key === ' ' || e.key === 'Enter' || e.key.startsWith('Arrow')) return; }   // Bedienelement hat den Fokus
      const k = e.key;
      if (!this.help.hidden) { if (k === 'Escape' || k === 'Enter' || k === ' ') { e.preventDefault(); this.hideHelp(); } return; }
      if (k === 'ArrowRight') this.turn('right');
      else if (k === 'ArrowLeft') this.turn('left');
      else if (k === ' ' || k === 'PageDown') { e.preventDefault(); e.shiftKey ? this.prev() : this.next(); }
      else if (k === 'PageUp') this.prev();
      else if (k === 'Home') this.show(0);
      else if (k === 'End') this.show(this.comic.pageCount - 1);
      else if (k === 'Escape') this.close();
      else if (k === '+' || k === '=') this.zoomAt(this.zoom * 1.4, this.stage.clientWidth / 2, this.stage.clientHeight / 2);
      else if (k === '-') this.zoomAt(this.zoom / 1.4, this.stage.clientWidth / 2, this.stage.clientHeight / 2);
    });

    new ResizeObserver(() => {
      if (!this.current) return;
      const pairNow = this.current.pages.length === 2, pairWanted = this.wantsSpread() && this.page > 0;
      if (pairNow !== pairWanted && !(pairWanted && this.current.pages.length === 1)) this.show(this.page);
      else { this.layout(); }
    }).observe(this.stage);
  }

  pos(e) {
    const r = this.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  onDown(e) {
    if (!this.current) return;
    this.hideEnd();
    this.stage.setPointerCapture(e.pointerId);
    const p = this.pos(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 1) {
      this.gesture = { x0: p.x, y0: p.y, t0: performance.now(), moved: false, tx0: this.tx, ty0: this.ty, pinched: false };
    } else if (this.pointers.size === 2 && this.gesture) {
      const [a, b] = [...this.pointers.values()];
      this.gesture.pinched = this.gesture.moved = true;
      this.gesture.dist0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      this.gesture.zoom0 = this.zoom;
    }
  }

  onMove(e) {
    if (!this.pointers.has(e.pointerId) || !this.gesture) return;
    const p = this.pos(e);
    this.pointers.set(e.pointerId, p);
    const g = this.gesture;
    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.zoomAt(g.zoom0 * dist / g.dist0, mid.x, mid.y);
      return;
    }
    const dx = p.x - g.x0, dy = p.y - g.y0;
    if (!g.moved && Math.hypot(dx, dy) > 8) g.moved = true;
    const sc = this.scrollable();
    if (g.moved && (sc.x || sc.y) && !g.pinched) {
      this.tx = g.tx0 + dx;
      this.ty = g.ty0 + dy;
      this.apply();
    }
  }

  onUp(e, cancelled = false) {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.pos(e);
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (this.pointers.size > 0 || !g) return;
    this.gesture = null;
    if (this.zoom < 1.05 && this.zoom !== 1) { this.zoom = 1; this.apply(); }
    if (cancelled) return;
    const dt = performance.now() - g.t0;
    const dx = p.x - g.x0, dy = p.y - g.y0;
    if (!g.moved && dt < 500) return this.onTap(p);
    if (g.moved && !g.pinched && !this.scrollable().x && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      this.turn(dx < 0 ? 'right' : 'left');      // Wischen nach links = vorwärts (bei Manga umgekehrt)
    } else if (g.moved && !g.pinched && !this.scrollable().y && dy > 160 && dy > Math.abs(dx) * 1.5 && dt < 700) {
      this.close();                               // langes Wischen nach unten: zurück zur Bibliothek
    }
  }

  onTap(p) {
    if (!this.sheet.hidden) return;
    const SW = this.stage.clientWidth;
    if (p.x < SW * EDGE_ZONE) { this.setBars(false); return this.scrollStep('left') || this.turn('left'); }
    if (p.x > SW * (1 - EDGE_ZONE)) { this.setBars(false); return this.scrollStep('right') || this.turn('right'); }
    const now = performance.now();
    if (this.lastTap && now - this.lastTap.t < 300 && Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 40) {
      clearTimeout(this.tapTimer);
      this.lastTap = null;
      this.zoomAt(this.nextZoomLevel(), p.x, p.y);
      return;
    }
    this.lastTap = { t: now, x: p.x, y: p.y };
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => { this.lastTap = null; this.toggleBars(); this.updateNext(); }, 280);   // updateNext zeigt nur auf der letzten Seite etwas
  }

  onWheel(e) {
    e.preventDefault();
    if (!this.current) return;
    if (e.ctrlKey || e.metaKey) {
      const p = this.pos(e);
      this.zoomAt(this.zoom * Math.exp(-e.deltaY * 0.01), p.x, p.y);
    } else if (this.scrollable().x || this.scrollable().y) {
      this.tx -= e.deltaX; this.ty -= e.deltaY; this.apply();
    } else if (!this.wheelLock && Math.abs(e.deltaY) > 4) {
      this.wheelLock = true; setTimeout(() => { this.wheelLock = false; }, 250);
      e.deltaY > 0 ? this.next() : this.prev();
    }
  }
}

/** Seite eines geöffneten Comics als kleines Bild (URL; der Aufrufer gibt sie wieder frei). */
export async function pageThumb(comic, i, w = 220) {
  const blob = await comic.getPage(i);
  let bmp;
  try { bmp = await createImageBitmap(blob, { resizeWidth: w, resizeQuality: 'medium' }); }
  catch { bmp = await createImageBitmap(blob); }
  const h = Math.max(1, Math.round(bmp.height * w / bmp.width));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  const out = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Miniatur')), 'image/jpeg', 0.7));
  canvas.width = canvas.height = 0;                       // Speicher des Canvas sofort freigeben (Safari räumt sonst spät)
  return URL.createObjectURL(out);
}
