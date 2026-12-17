// Optionales Debug-Log: Mit "?debug=1" an der Adresse werden Zeitmessungen an den lokalen Testserver
// (tools/devserver.py, POST /log) geschickt und in logs/ipad-spike.log gesammelt.
const ON = typeof location !== 'undefined' && new URLSearchParams(location.search).has('debug');

export const debugOn = ON;

export function dlog(msg) {
  if (!ON) return;
  console.log('[cr]', msg);
  try { fetch('/log', { method: 'POST', body: msg, keepalive: true }).catch(() => {}); } catch { /* ignorieren */ }
}

export const now = () => performance.now();
export const ms = t0 => `${Math.round(performance.now() - t0)} ms`;
