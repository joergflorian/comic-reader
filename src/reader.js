// Comic-Reader: Anzeige, Gesten (Tippen, Wischen, Pinch-Zoom, Doppeltippen), Doppelseite, Manga-Modus, Kapitel.
//
// Speicher: Es werden nur wenige Seiten gleichzeitig dekodiert gehalten (Safari auf dem iPad hat ein enges Limit).

import { dlog, now, ms } from './debug.js';
import { el } from './dom.js';

const SETTINGS_KEY = 'cr.settings';
const DEFAULTS = { spread: 'auto', rtl: false, fit: 'page' };
const MAX_ZOOM = 8;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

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
    this.baseScale = 1; this.cw = 1; this.ch = 1;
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
    this.stage = el('div', { class: 'stage' });
    this.content = el('div', { class: 'content' });
    this.stage.append(this.content);
    this.spinner = el('div', { class: 'spinner', hidden: '' });
    this.message = el('div', { class: 'page-error', hidden: '' });

    this.titleEl = el('div', { class: 'title' });
    this.topBar = el('header', { class: 'bar top' },
      el('button', { class: 'btn', 'aria-label': 'Zurück zur Bibliothek', onclick: () => this.close() }, '‹ Bibliothek'),
      this.titleEl,
      el('button', { class: 'btn', 'aria-label': 'Einstellungen und Kapitel', onclick: () => this.toggleSheet(true) }, 'Ansicht'));

    this.slider = el('input', { type: 'range', min: '1', max: '1', value: '1', 'aria-label': 'Seite' });
    this.posEl = el('button', { class: 'pos', type: 'button', 'aria-label': 'Zu Seite springen', onclick: () => this.startJump() });
    this.scrub = el('div', { class: 'scrub', hidden: '' });
    this.endCard = el('div', { class: 'endcard', hidden: '' });
    this.bottomBar = el('footer', { class: 'bar bottom' }, this.slider, this.posEl);

    this.sheet = el('div', { class: 'sheet', hidden: '', onclick: e => { if (e.target === this.sheet) this.toggleSheet(false); } });
    this.sheetBody = el('div', { class: 'sheet-body' });
    this.sheet.append(this.sheetBody);

    r.append(this.stage, this.spinner, this.message, this.scrub, this.endCard, this.topBar, this.bottomBar, this.sheet);
  }

  buildSheet() {
    const seg = (label, key, options) => {
      const row = el('div', { class: 'row' }, el('div', { class: 'label' }, label));
      const group = el('div', { class: 'seg', role: 'group', 'aria-label': label });
      for (const [value, text] of options) {
        const b = el('button', { class: 'seg-btn', 'aria-pressed': String(this.settings[key] === value), onclick: () => {
          if (key === 'spread') {                                   // Doppelseite: global
            this.defaults.spread = value;
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.defaults));
          } else {                                                  // Richtung und Anpassung: pro Serie
            this.prefs[key] = value;
            this.hooks.onPrefs && this.hooks.onPrefs({ ...this.prefs });
          }
          this.settings = { ...this.defaults, ...this.prefs };
          for (const x of group.children) x.setAttribute('aria-pressed', String(x === b));
          this.applySettings();
        } }, text);
        group.append(b);
      }
      row.append(group);
      return row;
    };
    this.sheetBody.replaceChildren(
      el('div', { class: 'sheet-head' }, el('h2', {}, 'Ansicht'), el('button', { class: 'btn', onclick: () => this.toggleSheet(false) }, 'Fertig')),
      seg('Doppelseite', 'spread', [['off', 'Aus'], ['auto', 'Automatisch'], ['on', 'Immer']]),
      seg('Leserichtung (gilt für diese Serie)', 'rtl', [[false, 'Links → Rechts'], [true, 'Rechts → Links (Manga)']]),
      seg('Anpassen (gilt für diese Serie)', 'fit', [['page', 'Ganze Seite'], ['width', 'Breite']]),
    );
    if (this.comic.format !== 'cbr') {
      this.sheetBody.append(el('button', { class: 'btn', type: 'button', onclick: () => { this.toggleSheet(false); this.openGrid(); } }, 'Seitenübersicht'));
    }
    const chapters = this.comic.chapters || [];
    if (chapters.length) {
      const list = el('div', { class: 'chapters' });
      chapters.forEach(c => list.append(el('button', { class: 'chapter', onclick: () => { this.toggleSheet(false); this.show(c.start); } },
        el('span', {}, c.title), el('span', { class: 'muted' }, `ab Seite ${c.start + 1}`))));
      this.sheetBody.append(el('h3', {}, 'Kapitel'), list);
    }
  }

  toggleSheet(open) {
    this.sheet.hidden = !open;
    if (open) { this.buildSheet(); clearTimeout(this.barTimer); }
  }

  // ------------------------------------------------------------------ Öffnen / Schließen
  clearCaches() {
    for (const p of this.imgCache.values()) p.then(img => URL.revokeObjectURL(img.dataset.url), () => {});
    this.imgCache.clear();
    this.blobCache.clear();
  }

  async open(comic, { title = '', startPage = 0, prefs = {} } = {}) {
    this.clearCaches();
    this.token++;
    this.comic = comic;
    this.prefs = { ...prefs };
    this.settings = { ...this.defaults, ...this.prefs };
    this.titleEl.textContent = title;
    this.slider.max = String(comic.pageCount);
    this.root.hidden = false;
    this.sheet.hidden = true;
    this.hideEnd();
    this.setBars(true);
    this.applyDirection();
    await this.show(clamp(startPage, 0, comic.pageCount - 1));
    this.barTimer = setTimeout(() => this.setBars(false), 2500);
  }

  async close() {
    const comic = this.comic;
    this.token++;
    this.comic = null;
    this.current = null;
    clearTimeout(this.barTimer);
    this.content.replaceChildren();
    this.clearCaches();
    this.hideEnd();
    this.root.hidden = true;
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
        if (img.complete && img.naturalWidth) return res();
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
  async show(p, { single = false, atEnd = false } = {}) {
    if (!this.comic) return;
    const total = this.comic.pageCount;
    p = clamp(p, 0, total - 1);
    const token = ++this.token;
    const slow = setTimeout(() => { this.spinner.hidden = false; }, 200);
    let hinted = false;
    const hint = setTimeout(() => {                              // iCloud-Dateien werden beim ersten Zugriff erst geladen
      if (token !== this.token) return;
      hinted = true;
      this.message.textContent = 'Wird geladen … bei Dateien aus iCloud kann das dauern.';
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
      this.zoom = 1; this.tx = 0; this.ty = 0;
      this.layout();
      if (atEnd) this.jumpToEnd();
      this.updateChrome();
      this.hooks.onPage && this.hooks.onPage(p, total);
      this.trim(p);
      this.prefetch(p + pages.length);
    } catch (e) {
      if (token !== this.token) return;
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
    let x = 0;
    this.content.replaceChildren();
    for (const k of order) {
      const im = imgs[k];
      im.style.cssText = `left:${x}px;top:0;width:${widths[k]}px;height:${H}px`;
      this.content.append(im);
      x += widths[k];
    }
    this.cw = x; this.ch = H;
    this.content.style.width = `${this.cw}px`;
    this.content.style.height = `${this.ch}px`;
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight;
    this.baseScale = this.settings.fit === 'width' ? SW / this.cw : Math.min(SW / this.cw, SH / this.ch);
    this.apply();
  }

  apply() {
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight;
    const s = this.baseScale * this.zoom;
    const w = this.cw * s, h = this.ch * s;
    this.tx = w <= SW ? (SW - w) / 2 : clamp(this.tx, SW - w, 0);
    this.ty = h <= SH ? (SH - h) / 2 : clamp(this.ty, SH - h, 0);
    this.content.style.transform = `translate3d(${this.tx}px,${this.ty}px,0) scale(${s})`;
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

  /** Ist der Inhalt in einer Richtung größer als die Bühne (Zoom oder Anpassung "Breite")? */
  scrollable() {
    const s = this.baseScale * this.zoom;
    return { x: this.cw * s > this.stage.clientWidth + 1, y: this.ch * s > this.stage.clientHeight + 1 };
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
    const minX = Math.min(0, SW - this.cw * k), minY = Math.min(0, SH - this.ch * k);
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

  /** Nach dem Zurückblättern ans Ende der vorherigen Seite springen (bei Breiten-Anpassung/Zoom). */
  jumpToEnd() {
    const sc = this.scrollable();
    const SW = this.stage.clientWidth, SH = this.stage.clientHeight, k = this.baseScale * this.zoom;
    if (sc.y) this.ty = Math.min(0, SH - this.ch * k);
    if (sc.x) this.tx = this.settings.rtl ? 0 : Math.min(0, SW - this.cw * k);
    this.apply();
  }

  updateChrome() {
    const n = this.comic.pageCount;
    const first = this.page + 1;
    const last = this.page + this.current.pages.length;
    this.slider.value = String(first);
    this.posEl.textContent = first === last ? `${first} / ${n}` : `${first}–${last} / ${n}`;
  }

  /** Tippen auf "12 / 48": Seitenzahl eintippen und springen. */
  startJump() {
    if (!this.comic) return;
    clearTimeout(this.barTimer);
    const n = this.comic.pageCount;
    const input = el('input', { class: 'jump', type: 'number', inputmode: 'numeric', min: '1', max: String(n), value: String(this.page + 1), 'aria-label': `Zu Seite springen (1 bis ${n})` });
    this.posEl.hidden = true;
    this.bottomBar.append(input);
    input.focus();
    input.select();
    const finish = go => {
      if (!input.isConnected) return;
      const v = parseInt(input.value, 10);
      input.remove();
      this.posEl.hidden = false;
      if (go && v >= 1) this.show(Math.min(v, n) - 1);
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
    const closeGrid = () => { io.disconnect(); for (const u of urls.values()) URL.revokeObjectURL(u); overlay.remove(); };
    const list = el('div', { class: 'thumbs' });
    overlay.append(el('div', { class: 'grid-head' }, el('h2', {}, 'Seiten'), el('button', { class: 'btn', type: 'button', onclick: closeGrid }, 'Schließen')), list);

    let busy = 0; const queue = [];
    const pump = () => {
      while (busy < 2 && queue.length) {
        const [i, cell] = queue.shift();
        busy++;
        this.thumb(i).then(url => { urls.set(i, url); cell.replaceChildren(el('img', { src: url, alt: '' }), el('span', {}, String(i + 1))); })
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
        onclick: () => { closeGrid(); this.show(i); } }, el('span', {}, String(i + 1)));
      list.append(cell);
      io.observe(cell);
    }
    this.root.append(overlay);
    list.children[this.page] && list.children[this.page].scrollIntoView({ block: 'center' });
  }

  async thumb(i) {
    const blob = await this.comic.getPage(i);
    let bmp;
    try { bmp = await createImageBitmap(blob, { resizeWidth: 220, resizeQuality: 'medium' }); }
    catch { bmp = await createImageBitmap(blob); }
    const w = 220, h = Math.max(1, Math.round(bmp.height * w / bmp.width));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    const out = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Miniatur')), 'image/jpeg', 0.7));
    return URL.createObjectURL(out);
  }

  applyDirection() { this.slider.style.direction = this.settings.rtl ? 'rtl' : 'ltr'; }

  applySettings() {
    this.applyDirection();
    if (this.comic) this.show(this.page);
  }

  // ------------------------------------------------------------------ Navigation
  next() {
    if (!this.current) return;
    const target = this.page + this.current.pages.length;
    if (target >= this.comic.pageCount) return this.showEnd();
    this.show(target);
  }

  async prev() {
    if (!this.current) return;
    const t = this.page - 1;
    if (t < 0) return this.flash('Erste Seite');
    if (t >= 1 && this.wantsSpread()) {
      try {
        const [a, b] = await Promise.all([this.image(t - 1, true), this.image(t, true)]);
        if (t - 1 >= 1 && a.naturalWidth <= a.naturalHeight && b.naturalWidth <= b.naturalHeight) return this.show(t - 1);
      } catch { /* dann einzeln */ }
      return this.show(t, { single: true, atEnd: true });
    }
    this.show(t, { single: true, atEnd: true });
  }

  /** Visuelle Richtung -> Seitenrichtung (bei Manga vertauscht). */
  turn(visual) { (visual === 'right') !== this.settings.rtl ? this.next() : this.prev(); }

  flash(text) {
    this.message.textContent = text;
    this.message.hidden = false;
    this.message.onclick = null;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.message.hidden = true; }, 1200);
  }

  /** Am Ende des Bandes: Hinweis mit "Weiter mit nächstem Band" (falls die App einen kennt). */
  showEnd() {
    const info = this.hooks.onEnd ? this.hooks.onEnd() : null;
    const buttons = [];
    if (info && info.linked) {
      buttons.push(el('button', { class: 'btn primary', type: 'button', onclick: () => { this.hideEnd(); this.hooks.onNext && this.hooks.onNext(); } }, `Weiter: ${info.title}`));
    }
    buttons.push(el('button', { class: 'btn', type: 'button', onclick: () => this.close() }, 'Zur Bibliothek'));
    this.endCard.replaceChildren(...[
      el('strong', {}, 'Ende erreicht'),
      info && !info.linked ? el('span', { class: 'muted' }, `Nächster Band „${info.title}“ ist nicht verbunden.`) : null,
      el('div', { class: 'endcard-actions' }, ...buttons),
    ].filter(Boolean));
    this.endCard.hidden = false;
    this.setBars(false);
  }

  hideEnd() { this.endCard.hidden = true; }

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
    // Safari-eigenes Seiten-Zoomen verhindern
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) st.addEventListener(t, e => e.preventDefault());

    this.slider.addEventListener('input', () => {
      const text = `${this.slider.value} / ${this.comic ? this.comic.pageCount : ''}`;
      this.posEl.textContent = text;
      this.scrub.textContent = text;
      this.scrub.hidden = false;
    });
    this.slider.addEventListener('change', () => { this.scrub.hidden = true; this.show(Number(this.slider.value) - 1, { single: false }); });

    addEventListener('keydown', e => {
      if (!this.comic || this.root.hidden || !this.sheet.hidden || (e.target && e.target.type === 'number')) return;
      const k = e.key;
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
    if (p.x < SW * 0.3) { this.setBars(false); return this.scrollStep('left') || this.turn('left'); }
    if (p.x > SW * 0.7) { this.setBars(false); return this.scrollStep('right') || this.turn('right'); }
    const now = performance.now();
    if (this.lastTap && now - this.lastTap.t < 300 && Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 40) {
      clearTimeout(this.tapTimer);
      this.lastTap = null;
      this.zoom > 1.2 ? this.zoomAt(1, p.x, p.y) : this.zoomAt(2.5, p.x, p.y);
      return;
    }
    this.lastTap = { t: now, x: p.x, y: p.y };
    clearTimeout(this.tapTimer);
    this.tapTimer = setTimeout(() => { this.lastTap = null; this.toggleBars(); }, 280);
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
