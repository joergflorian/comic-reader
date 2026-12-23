// Verlauf (Filter „Gelesen“): wann ein Comic fertig war, und der aufklappbare Blick in seine Seiten.
import { el } from './dom.js';
import { dlog, now, ms } from './debug.js';

const dayStart = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const daysAgo = (t, now) => Math.round((dayStart(now) - dayStart(t)) / 864e5);
const sameYear = (a, b) => new Date(a).getFullYear() === new Date(b).getFullYear();

/** Überschrift, unter der ein Comic im Verlauf steht. */
export function bucketOf(t, now = Date.now()) {
  const days = daysAgo(t, now);
  if (days <= 0) return 'Heute';
  if (days < 7) return 'Diese Woche';
  return new Date(t).toLocaleDateString('de-DE', sameYear(t, now) ? { month: 'long' } : { month: 'long', year: 'numeric' });
}

/** Zeile unter dem Cover: Uhrzeit, „gestern“, Wochentag oder Datum. */
export function whenText(t, now = Date.now()) {
  const days = daysAgo(t, now), d = new Date(t);
  if (days <= 0) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr';
  if (days === 1) return 'gestern';
  if (days < 7) return d.toLocaleDateString('de-DE', { weekday: 'long' });
  return d.toLocaleDateString('de-DE', sameYear(t, now) ? { day: 'numeric', month: 'numeric' } : { day: 'numeric', month: 'numeric', year: 'numeric' });
}

/** Gelesene Comics als [Überschrift, Comics], neueste zuerst. Nur Abgehaktes hat kein Lesedatum und steht am Ende. */
export function historyGroups(list, now = Date.now()) {
  const groups = new Map();
  for (const c of list.filter(c => !c.marked).sort((a, b) => b.lastRead - a.lastRead)) {
    const title = bucketOf(c.lastRead, now);
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(c);
  }
  const marked = list.filter(c => c.marked);
  if (marked.length) groups.set('Nur abgehakt', marked);
  return [...groups];
}

/** Bis zu `k` Seiten, gleichmäßig über das Heft verteilt, erste und letzte immer dabei. */
export function samplePages(total, k = 12) {
  if (total <= k) return Array.from({ length: total }, (_, i) => i);
  return Array.from({ length: k }, (_, i) => Math.round(i * (total - 1) / (k - 1)));
}

/**
 * Der aufgeklappte Streifen unter einer Reihe. `open` liefert das geöffnete Comic (oder ist null, wenn es nicht verbunden ist),
 * `thumb(comic, i)` eine Bild-URL. Die Seiten kommen nacheinander, nichts davon wird gespeichert.
 */
export function pageStrip({ name, info, total, open, thumb, onPage, onAgain, onClose, onConnect, slowTip = '' }) {
  let closed = false;
  const urls = [];
  const root = el('section', { class: 'strip', 'aria-label': `Seiten von ${name}` },
    el('div', { class: 'strip-head' },
      el('div', { class: 'strip-title' }, el('strong', {}, name), el('span', { class: 'muted' }, info)),
      el('button', { class: 'btn primary', type: 'button', onclick: onAgain }, 'Nochmal lesen'),
      el('button', { class: 'btn', type: 'button', onclick: onClose }, 'Zuklappen')));
  let slow = null;
  const dispose = () => {
    closed = true;
    clearTimeout(slow);
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
  };
  if (!open) {
    root.append(el('p', { class: 'strip-note' }, 'Zum Reinlesen muss das Comic verbunden sein. ',
      el('button', { class: 'btn', type: 'button', onclick: onConnect }, 'Ordner verbinden')));
    return { el: root, dispose };
  }

  const indexes = samplePages(total);
  const cells = indexes.map(i => el('button', { class: 'strip-page', type: 'button', 'aria-label': `Ab Seite ${i + 1} lesen`, onclick: () => onPage(i) },
    el('span', { class: 'strip-img' }), el('span', {}, `S. ${i + 1}`)));
  root.append(el('div', { class: 'strip-pages' }, ...cells));
  const wait = el('p', { class: 'strip-note muted', role: 'status' }, 'Lädt Seiten …');
  root.append(wait);
  slow = setTimeout(() => { wait.textContent = `Lädt Seiten … ${slowTip}`; }, 4000);
  const ready = () => { clearTimeout(slow); wait.remove(); };
  const failed = () => root.append(el('p', { class: 'strip-note muted' }, 'Die Vorschau lässt sich gerade nicht laden. Ein Tipp auf eine Seite öffnet sie trotzdem.'));

  (async () => {
    const t0 = now();
    let comic;
    try { comic = await open(); }
    catch (e) { dlog(`Vorschau: ${name} lässt sich nicht öffnen: ${(e && e.message) || e}`, 'warn'); if (!closed) { ready(); failed(); } return; }
    let errors = 0, lastError = '';
    for (let n = 0; n < indexes.length && !closed; n++) {
      try {
        const url = await thumb(comic, indexes[n]);
        if (closed) { URL.revokeObjectURL(url); break; }
        urls.push(url);
        cells[n].firstChild.replaceChildren(el('img', { src: url, alt: '' }));
        ready();
      } catch (e) { errors++; lastError = (e && e.message) || String(e); }
    }
    if (!closed) {
      ready();
      dlog(`Vorschau: ${name}, ${urls.length} von ${indexes.length} Seiten in ${ms(t0)}${errors ? `, ${errors} Fehler (${lastError})` : ''}`, errors ? 'warn' : 'info');
      if (errors === indexes.length) failed();
    }
    Promise.resolve(comic.close()).catch(() => {});
  })();
  return { el: root, dispose };
}
