"""Lokaler Testserver: liefert den Projektordner aus und sammelt Logzeilen der App (mit ?debug=1 an der Adresse).

Start:  python tools/devserver.py [port]
Log:    logs/app.log   (wird bei 1 MB nach app.log.1 rotiert, es bleibt höchstens eine alte Datei)
Lesen:  GET /log?tail=200   oder die Datei direkt

Die App schickt die Zeilen gebündelt als JSON {"sid": "...", "lines": [...]}. Der Server begrenzt zusätzlich:
Body höchstens 64 KB, je Sitzung höchstens 2000 Zeilen.
"""
import json
import os
import sys
import threading
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
LOG_DIR = os.path.join(ROOT, 'logs')
LOG_FILE = os.path.join(LOG_DIR, 'app.log')
MAX_BODY = 64 * 1024
MAX_FILE = 1024 * 1024
MAX_PER_SESSION = 2000

_lock = threading.Lock()
_counts = {}


def append(client, sid, lines):
    """Hängt Zeilen an die Logdatei an (mit Rotation und Sitzungs-Limit). Gibt die Zahl der geschriebenen Zeilen zurück."""
    with _lock:
        used = _counts.get(sid, 0)
        room = max(0, MAX_PER_SESSION - used)
        lines = lines[:room]
        if not lines:
            return 0
        _counts[sid] = used + len(lines)
        os.makedirs(LOG_DIR, exist_ok=True)
        if os.path.exists(LOG_FILE) and os.path.getsize(LOG_FILE) > MAX_FILE:
            os.replace(LOG_FILE, LOG_FILE + '.1')
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            for line in lines:
                f.write(f'[{client} {sid}] {line}\n')
        return len(lines)


# Der Server lauscht im ganzen WLAN (nötig für den iPad-Test): ausgeliefert wird nur, was die App selbst braucht.
# Alles andere (.git, logs, testdata, node_modules …) bleibt unsichtbar. Geprüft wird der aufgelöste Pfad auf der Platte,
# damit Großschreibung, %-Kodierung oder Windows-Kurznamen die Sperre nicht umgehen.
SERVED = {'index.html', 'styles.css', 'sw.js', 'manifest.webmanifest', 'src', 'vendor', 'icons', 'kurzbefehl'}


def allowed(path):
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(ROOT))
    if rel == '.':
        return True
    parts = rel.split(os.sep)
    return parts[0].lower() in SERVED and not any(p.startswith('.') for p in parts)


class Handler(SimpleHTTPRequestHandler):
    def send_head(self):                                  # gilt für GET und HEAD
        if not allowed(self.translate_path(self.path)):
            self.send_error(404)
            return None
        return super().send_head()

    def do_POST(self):
        if self.path != '/log':
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
        except ValueError:
            length = -1
        if length < 0 or length > MAX_BODY:
            self.send_error(413 if length > MAX_BODY else 400)
            return
        body = self.rfile.read(length).decode('utf-8', 'replace')
        sid, lines = '-', []
        try:
            data = json.loads(body)
            sid = str(data.get('sid', '-'))[:12]
            lines = [str(x)[:700].replace('\r', ' ').replace('\n', ' ') for x in data.get('lines', [])][:200]
        except (ValueError, AttributeError):          # alter Stil: eine einzelne Zeile als Text
            lines = [datetime.now().strftime('%H:%M:%S') + ' ' + body[:700]]
        append(self.client_address[0], sid, lines)
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path.split('?')[0] == '/log':
            tail = 200
            if 'tail=' in self.path:
                try:
                    tail = max(1, min(2000, int(self.path.split('tail=')[1].split('&')[0])))
                except ValueError:
                    pass
            text = ''
            if os.path.exists(LOG_FILE):
                with open(LOG_FILE, encoding='utf-8', errors='replace') as f:
                    text = ''.join(f.readlines()[-tail:])
            data = text.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def log_message(self, fmt, *args):                # keine Zeile je Dateizugriff in der Konsole
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


class Server(ThreadingHTTPServer):
    request_queue_size = 128      # Vorgabe ist 5: beim Laden vieler Module wies der Server sonst Verbindungen ab


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    server = Server(('0.0.0.0', port), partial(Handler, directory=ROOT))
    print(f'Server auf http://0.0.0.0:{port}  (Log: {LOG_FILE})', flush=True)
    server.serve_forever()
