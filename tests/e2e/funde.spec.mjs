// Fälle aus dem Code-Review von 1.0.43: Weiterlesen, Escape, gemerkter Ordner, voller Speicher, VoiceOver.
import { test, expect, library, card, comicFile, openComic, showBars, pickFiles } from './app.mjs';

const shelf = page => page.locator('.shelf-card');
const nurWindows = info => test.skip(info.project.name !== 'windows', 'nur am PC');

async function read(page, title, key) {
  await openComic(page, title);
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press(key);
  await expect(page.locator('.pos')).not.toHaveText(/^1\b/);
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
}

/** Ein echter Ordner im Browserspeicher, den der (ersetzte) Ordner-Dialog liefert. */
async function folder(page, name, comics) {
  const files = await Promise.all(comics.map((n, i) => comicFile(n, { pages: 6 + i })));
  await page.evaluate(async ([name, list]) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
    for (const [file, b64] of list) {
      const w = await (await dir.getFileHandle(file, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
      await w.close();
    }
    window.showDirectoryPicker = async () => dir;
  }, [name, files.map(f => [f.name, f.buffer.toString('base64')])]);
}

test('Nur als gelesen abhaken füllt „Weiterlesen“ nicht', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Als gelesen markieren' }).click();
  await expect(card(page, 'Alpha 01').locator('.done')).toBeVisible();
  await expect(shelf(page)).toHaveCount(0);
});

test('Ein früher angefangener Band verdrängt den nächsten nicht', async ({ page }) => {
  await library(page, ['Beta 01.cbz', 'Beta 02.cbz', 'Beta 03.cbz']);
  await read(page, 'Beta 01', 'ArrowRight');
  await read(page, 'Beta 02', 'End');
  await expect(shelf(page)).toHaveCount(1);
  await expect(shelf(page)).toContainText('Als Nächstes: Band 3');
});

test('Der Lesestand für VoiceOver steht nicht zusätzlich als eigenes Element da', async ({ page }) => {
  await library(page);
  await expect(page.locator('[id^=card-state-]').first()).toBeHidden();
});

test('Voller Speicher wird nicht als beschädigte Datei gemeldet', async ({ page }) => {
  await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await pickFiles(page, [await comicFile('Eins.cbz'), await comicFile('Zwei.cbz', { pages: 7 })]);
  await expect(page.locator('#toast')).toContainText('nicht gespeichert');
  await expect(page.locator('#toast')).not.toContainText('nicht lesbar');
  await page.locator('#toast').getByRole('button', { name: 'Details' }).click();
  await expect(page.locator('#libSheet')).toContainText('Speicher des Browsers ist voll');
  await expect(page.locator('#libSheet .problem').first()).not.toContainText('beschädigt');
});

test('Escape schließt das Fenster und behält die Auswahl', async ({ page }, info) => {
  test.skip(!['windows', 'android'].includes(info.project.name), 'CloseWatcher gibt es nur in Edge und Chrome');
  await library(page);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await page.getByRole('button', { name: 'Alpha 01 auswählen' }).click();
  await page.locator('#selbar').getByRole('button', { name: 'Serie' }).click();
  await expect(page.locator('#libSheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#libSheet')).toBeHidden();
  await expect(page.locator('#library')).toHaveClass(/selecting/);
  await expect(page.locator('.card.selected')).toHaveCount(1);
});

test('PC: eine unlesbare Datei im Ordner verhindert das Verbinden nicht', async ({ page }, info) => {
  nurWindows(info);
  await folder(page, 'Sperre', ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.evaluate(() => {
    const get = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = function () {
      return this.name === 'Alpha 02.cbz' ? Promise.reject(new DOMException('locked', 'NotReadableError')) : get.call(this);
    };
  });
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(page.locator('#toast')).toContainText('Alpha 02.cbz');
});

test('PC: liegt ein Comic nicht mehr im gemerkten Ordner, bietet die App die Ordnerwahl an', async ({ page }, info) => {
  nurWindows(info);
  await folder(page, 'Alt', ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
  await page.evaluate(async () => (await (await navigator.storage.getDirectory()).getDirectoryHandle('Alt')).removeEntry('Alpha 02.cbz'));
  await page.reload();
  await expect(page.locator('.card.offline')).toHaveCount(1);
  await folder(page, 'Neu', ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.getByRole('button', { name: 'Alpha 02 öffnen', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('liegt nicht im Ordner „Alt“');
  await page.locator('#toast').getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('#reader .content img').first()).toBeVisible();
});

test('PC: die Hilfe verlangt nach einem Update keine neue Ordnerwahl', async ({ page }, info) => {
  nurWindows(info);
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Hilfe' }).click();
  await expect(page.getByRole('dialog', { name: 'Hilfe' })).not.toContainText('du wählst den Ordner einmal erneut');
});
