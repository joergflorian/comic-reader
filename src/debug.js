// Protokoll der App (Logger).
//
// Immer an, aber billig: Meldungen landen in einem Ringpuffer (max. 400 Zeilen) im Speicher und werden gedrosselt als
// letzte 200 Zeilen in localStorage gesichert. Beim nächsten Start wird die Sitzung davor als "vorherige" aufbewahrt, damit
// man nach einem Absturz oder Neustart noch sieht, was passiert ist. Angezeigt wird es in der App unter "Mehr → Protokoll".
//
// Mit "?debug=1" an der Adresse werden die Zeilen zusätzlich gebündelt (alle 1,5 s, nicht einzeln) an den lokalen Testserver
// geschickt (tools/devserver.py, POST /log). Das ist begrenzt: höchstens 800 Zeilen je Sitzung, gleiche Meldungen in Folge
// werden zusammengefasst, und nach drei Fehlschlägen wird das Senden eingestellt. Der Server rotiert die Logdatei zusätzlich.
//
// Benutzung:  dlog('Text')   dlog('Text', 'warn' | 'error')

const LOG_KEY = 'cr.log';
const PREV_KEY = 'cr.logPrev';
const MAX_MEM = 400;                     // Zeilen im Speicher
const MAX_SAVED = 200;                   // Zeilen in localStorage
const MAX_LINE = 600;                    // Zeichen je Zeile
const MAX_REMOTE = 800;                  // Zeilen je Sitzung zum Testserver
const FLUSH_MS = 1500;

const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const debugOn = params.has('debug');
export const now = () => performance.now();
export const ms = t0 => `${Math.round(performance.now() - t0)} ms`;

const sid = Math.random().toString(36).slice(2, 6);
const entries = [];                      // { t: Zeitstempel, l: Stufe, m: Text, n: Wiederholungen }
let saveTimer = null, flushTimer = null;
let queue = [], sent = 0, fails = 0, remoteOn = debugOn;

try {                                    // Sitzung davor aufheben
  const old = localStorage.getItem(LOG_KEY);
  if (old) localStorage.setItem(PREV_KEY, old);
  localStorage.removeItem(LOG_KEY);
} catch { /* Speicher gesperrt: dann eben ohne Sicherung */ }

const pad = (n, w = 2) => String(n).padStart(w, '0');
function clock(t) {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
const LEVEL = { info: 'INFO', warn: 'WARN', error: 'FEHL' };
const format = e => `${clock(e.t)} ${LEVEL[e.l] || 'INFO'} ${e.m}${e.n > 1 ? ` (×${e.n})` : ''}`;

export function dlog(msg, level = 'info') {
  const m = String(msg).slice(0, MAX_LINE);
  const last = entries[entries.length - 1];
  if (last && last.l === level && last.m === m) { last.n++; schedulePersist(); return; }   // gleiche Meldung in Folge: zusammenfassen
  const e = { t: Date.now(), l: level, m, n: 1 };
  entries.push(e);
  if (entries.length > MAX_MEM) entries.shift();
  if (debugOn) {
    console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log']('[cr]', m);
    enqueue(e);
  }
  schedulePersist();
}

// ---------------------------------------------------------------- Sichern im Gerät
function schedulePersist() {
  if (saveTimer) return;
  saveTimer = setTimeout(persist, 2000);
}
function persist() {
  saveTimer = null;
  try { localStorage.setItem(LOG_KEY, JSON.stringify(entries.slice(-MAX_SAVED))); }
  catch { /* voll: Protokoll bleibt im Speicher */ }
}

// ---------------------------------------------------------------- Testserver (nur mit ?debug=1)
function enqueue(e) {
  if (!remoteOn) return;
  if (sent + queue.length >= MAX_REMOTE) {
    queue.push('--- Limit für diese Sitzung erreicht, weitere Zeilen nur lokal ---');
    flush();
    sent = MAX_REMOTE;                    // ab jetzt nichts mehr schicken
    remoteOn = false;
    return;
  }
  queue.push(format(e));
  if (queue.length >= 25) flush();
  else if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
}
function flush() {
  clearTimeout(flushTimer); flushTimer = null;
  if (!queue.length) return;
  const lines = queue; queue = [];
  sent += lines.length;
  try {
    fetch('/log', { method: 'POST', body: JSON.stringify({ sid, lines }), headers: { 'Content-Type': 'text/plain' }, keepalive: true })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); fails = 0; })
      .catch(() => { if (++fails >= 3) remoteOn = false; });
  } catch { remoteOn = false; }
}

if (typeof document !== 'undefined') {
  const settle = () => { if (saveTimer) { clearTimeout(saveTimer); persist(); } flush(); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) settle(); });
  addEventListener('pagehide', settle);
  // Fehler, die sonst unbemerkt bleiben
  addEventListener('error', e => dlog(`Fehler: ${e.message}${e.filename ? ` (${String(e.filename).split('/').pop()}:${e.lineno})` : ''}`, 'error'));
  addEventListener('unhandledrejection', e => dlog('Promise-Fehler: ' + ((e.reason && e.reason.message) || e.reason), 'error'));
}

// ---------------------------------------------------------------- Lesen (für die Anzeige in der App)
function readSaved(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
}

/** which: 'current' (diese Sitzung) oder 'previous' (die davor). Liefert fertig formatierte Zeilen. */
export function getLog(which = 'current') {
  const list = which === 'previous' ? readSaved(PREV_KEY) : entries;
  return list.map(format);
}
export function logStats(which = 'current') {
  const list = which === 'previous' ? readSaved(PREV_KEY) : entries;
  return { lines: list.length, warn: list.filter(e => e.l === 'warn').length, error: list.filter(e => e.l === 'error').length };
}
export function clearLog() {
  entries.length = 0;
  try { localStorage.removeItem(LOG_KEY); localStorage.removeItem(PREV_KEY); } catch { /* ignorieren */ }
}
export const sessionId = sid;
