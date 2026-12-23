import { test, expect } from '@playwright/test';

// Der Testserver ist im WLAN erreichbar: er darf nur die App ausliefern.
const BLOCKED = ['/.git/config', '/.GIT/config', '/%2egit/config', '/logs/app.log', '/Logs/app.log', '/src/..%2f.git/config',
  '/src/%2e%2e/logs/app.log', '/GIT~1/config', '/package.json', '/tools/devserver.py', '/testdata/', '/node_modules/yazl/package.json', '/.gitignore'];

test('Testserver: App ja, Projektinterna nein', async ({ request }) => {
  for (const path of ['/', '/index.html', '/src/app.js', '/styles.css', '/sw.js', '/vendor/zip.min.js', '/icons/icon-192.png', '/kurzbefehl/comics-loeschen.shortcut', '/log?tail=1'])
    expect((await request.get(path)).status(), path).toBe(200);
  for (const path of BLOCKED) {
    expect((await request.get(path)).status(), path).toBe(404);
    expect((await request.head(path)).status(), `HEAD ${path}`).toBe(404);
  }
});
