/**
 * Android-Zurücktaste und Escape schließen das oberste Fenster, statt die Seite zu verlassen (CloseWatcher; Safari kennt
 * ihn nicht, dort gibt es auch keine Zurücktaste). Gibt eine Funktion zurück, die die Überwachung wieder beendet.
 */
export function backCloses(close) {
  if (!window.CloseWatcher) return () => {};
  const watcher = new window.CloseWatcher();
  watcher.onclose = close;
  return () => watcher.destroy();
}

// Kleiner DOM-Helfer: el('button', { class: 'btn', onclick: fn }, 'Text', weitereKnoten)
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const ch of children) if (ch != null && ch !== false) node.append(ch);
  return node;
}
