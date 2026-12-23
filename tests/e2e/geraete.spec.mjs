// Windows und Android: Zurück-Taste, Rechtsklick, gemerkter Ordner, Texte.
import { test, expect, library, comicFile, openComic, showBars } from './app.mjs';

// Ersatz für die Zurück-Taste: die Überwachungen mitschreiben und die oberste auslösen
const fakeBack = page => page.addInitScript(() => {
  window.watchers = [];
  window.CloseWatcher = class { constructor() { window.watchers.push(this); } destroy() { window.watchers = window.watchers.filter(w => w !== this); } };
  window.back = () => { const w = window.watchers.pop(); if (w) w.onclose(); return !!w; };
});
const back = page => page.evaluate(() => window.back());

test('Zurück-Taste schließt Fenster, Menü, Auswahl und Reader-Überlagerungen', async ({ page }) => {
  await fakeBack(page);
  await page.reload();
  await library(page);
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Hilfe' }).click();
  await expect(page.locator('#libSheet')).toBeVisible();
  expect(await back(page)).toBe(true);
  await expect(page.locator('#libSheet')).toBeHidden();
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  expect(await back(page)).toBe(true);
  await expect(page.locator('.lpop')).toHaveCount(0);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  expect(await back(page)).toBe(true);
  await expect(page.locator('#library')).not.toHaveClass(/selecting/);
  await openComic(page, 'Beta');
  await showBars(page);
  await page.getByRole('button', { name: 'Hilfe zur Bedienung' }).click();
  await expect(page.locator('#reader .help')).toBeVisible();
  expect(await back(page)).toBe(true);
  await expect(page.locator('#reader .help')).toBeHidden();
  await expect(page.locator('#reader')).toBeVisible();
  expect(await back(page)).toBe(false);                          // nichts mehr offen: die Taste gehört wieder dem Reader
});

test('Rechtsklick auf ein Cover öffnet das Menü des Comics', async ({ page }) => {
  await library(page);
  await page.getByRole('button', { name: 'Beta öffnen', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' })).toBeVisible();
  await expect(page.locator('#reader')).toBeHidden();
});

test('Texte passen zum Gerät', async ({ page }, info) => {
  const apple = ['ipad-quer', 'ipad-hoch', 'iphone'].includes(info.project.name);
  await expect(page.locator('#emptyText')).toContainText(apple ? 'Dateien-App' : 'Wähle deinen Comic-Ordner.');
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Hilfe' }).click();
  const help = page.getByRole('dialog', { name: 'Hilfe' });
  if (apple) await expect(help).toContainText('Dateien-App');
  else {
    await expect(help).not.toContainText('Dateien-App');
    await expect(help).not.toContainText('Safari');
  }
});

test('PC: der gewählte Ordner wird gemerkt und nach dem Neuladen von selbst verbunden', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  const files = await Promise.all(['Alpha 01.cbz', 'Alpha 02.cbz'].map(n => comicFile(n)));
  await page.evaluate(async list => {
    const root = await navigator.storage.getDirectory();         // echter Ordner-Zugriff des Browsers, ohne Dialog
    const dir = await root.getDirectoryHandle('Comics', { create: true });
    for (const [name, b64] of list) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
      await w.close();
    }
    window.showDirectoryPicker = async () => dir;
  }, files.map(f => [f.name, f.buffer.toString('base64')]));
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('.card')).toHaveCount(2);
  await expect(page.locator('.card.offline')).toHaveCount(0);
  await expect(page.locator('#infobar')).toBeHidden();
  await expect(page.locator('#reader')).toBeHidden();
});

// Chrome und Edge lehnen beim Teilen manche Dateiarten ab (JSON): „Permission denied“, obwohl canShare() ja sagt
test('Sicherung speichern klappt auch, wenn der Browser das Teilen ablehnt', async ({ page }) => {
  await library(page);
  await page.evaluate(() => {
    delete window.showSaveFilePicker;                            // Browser ohne „Speichern unter“
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Sicherung speichern/ }).click();
  expect((await download).suggestedFilename()).toBe('comicreader-backup.json');
  await expect(page.locator('#toast')).toContainText('Download');
});

test('PC: „Speichern unter“ startet im Comic-Ordner und schreibt die Sicherung dorthin', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  const files = await Promise.all(['Alpha 01.cbz', 'Alpha 02.cbz'].map(n => comicFile(n)));
  await page.evaluate(async list => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('Comics', { create: true });
    for (const [name, b64] of list) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
      await w.close();
    }
    window.dir = dir;
    window.showDirectoryPicker = async () => dir;
    window.showSaveFilePicker = async options => {
      window.startedIn = options.startIn && options.startIn.name;
      return dir.getFileHandle(options.suggestedName, { create: true });
    };
  }, files.map(f => [f.name, f.buffer.toString('base64')]));
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Sicherung speichern/ }).click();
  await expect(page.locator('#toast')).toContainText('im Comic-Ordner gespeichert');
  expect(await page.evaluate(() => window.startedIn)).toBe('Comics');
  const text = await page.evaluate(async () => (await (await window.dir.getFileHandle('comicreader-backup.json')).getFile()).text());
  expect(JSON.parse(text).comics).toHaveLength(2);
});

test('„Speichern unter“ abgebrochen: keine Meldung, die Sicherung gilt weiter als offen', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  await library(page);
  await page.evaluate(() => { window.showSaveFilePicker = () => Promise.reject(new DOMException('abgebrochen', 'AbortError')); });
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Sicherung speichern/ }).click();
  await expect(page.locator('#toast')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('cr.lastExport'))).toBeNull();
});

// iPhone und iPad als App auf dem Home-Bildschirm: oben liegt die Statusleiste, der Testbrowser kennt sie nicht
test('Statusleiste: keine Lücke unter der Suche, Zeile 2 bleibt beim Scrollen darunter', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 500 });
  await page.evaluate(() => localStorage.setItem('cr.size', 'xs'));
  await page.reload();
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta.cbz', 'Gamma 01.cbz', 'Gamma 02.cbz', 'Gamma 03.cbz', 'Gamma 04.cbz', 'Gamma 05.cbz', 'Gamma 06.cbz', 'Gamma 07.cbz']);
  await page.addStyleTag({ content: ':root { --safe-t: 59px } .library { padding-bottom: 600px }' });
  const search = await page.locator('#search').boundingBox();
  const filters = await page.locator('#filters').boundingBox();
  expect(filters.y - search.y - search.height).toBeLessThan(20);
  // Zeile 2 darf die Kopfzeile nicht einmal mit ihrem Rand überdecken: am echten iPad lag sie sonst über Titel und Suche
  expect((await page.locator('#top').boundingBox()).y).toBeGreaterThanOrEqual(search.y + search.height);
  expect(search.y).toBeGreaterThanOrEqual(59);
  await page.evaluate(() => scrollTo(0, 400));
  await expect.poll(async () => (await page.locator('#filters').boundingBox()).y).toBeGreaterThanOrEqual(59);
  expect((await page.locator('#filters').boundingBox()).y).toBeLessThan(80);
  await page.getByRole('button', { name: /^Ungelesen/ }).click({ trial: true });     // nichts liegt darüber
  const oneShot = page.locator('.sgroup.oneshot .group-title .name');
  expect((await oneShot.boundingBox()).height).toBeLessThan(20);                    // „Einzelband“ in einer Zeile
});

test('PC: scheitert „Speichern unter“, wird die Sicherung heruntergeladen', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  await library(page);
  await page.evaluate(() => { window.showSaveFilePicker = () => Promise.reject(new DOMException('Permission denied', 'SecurityError')); });
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Sicherung speichern/ }).click();
  expect((await download).suggestedFilename()).toBe('comicreader-backup.json');
  await expect(page.locator('#toast')).toContainText('Download');
});
