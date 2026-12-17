"""Lokaler Testserver: liefert den Projektordner aus und nimmt Logzeilen der Spike-Seite per POST /log entgegen.

Start:  python tools/devserver.py [port]
Log:    logs/ipad-spike.log
"""
import os
import sys
from datetime import datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
LOG_DIR = os.path.join(ROOT, 'logs')
LOG_FILE = os.path.join(LOG_DIR, 'ipad-spike.log')
MAX_BODY = 64 * 1024


class Handler(SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path != '/log':
            self.send_error(404)
            return
        length = min(int(self.headers.get('Content-Length', 0)), MAX_BODY)
        body = self.rfile.read(length).decode('utf-8', 'replace')
        os.makedirs(LOG_DIR, exist_ok=True)
        stamp = datetime.now().strftime('%H:%M:%S')
        with open(LOG_FILE, 'a', encoding='utf-8') as f:
            f.write(f'{stamp} [{self.client_address[0]}] {body}\n')
        self.send_response(204)
        self.end_headers()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    server = ThreadingHTTPServer(('0.0.0.0', port), partial(Handler, directory=ROOT))
    print(f'Server auf http://0.0.0.0:{port}  (Log: {LOG_FILE})', flush=True)
    server.serve_forever()
