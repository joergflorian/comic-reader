// Als Nächstes, nur ansehen, Einzelheft, Abbrechen, Fehlertexte, VoiceOver.
import { test, expect, library, card, comicFile, openComic, showBars, pickFiles } from './app.mjs';

const pos = page => page.locator('.pos');
const shelf = page => page.locator('.shelf-card');
const read = async (page, title, key) => {
  await openComic(page, title);
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press(key);
  await expect(pos(page)).not.toHaveText(/^1\b/);
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
};

test('Weiterlesen: nach einem fertigen Band steht der nächste als „Als Nächstes“ oben', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta 01.cbz']);
  await read(page, 'Alpha 01', 'End');
  await expect(shelf(page)).toHaveCount(1);
  await expect(shelf(page)).toContainText('Als Nächstes: Band 2');
  await expect(shelf(page).locator('.sh-bar')).toHaveCount(0);
  await shelf(page).click();
  await expect(page.locator('#reader .title')).toHaveText(/Alpha\s*Band 2/);
});

test('Nur ansehen ändert den Lesestand nicht, erst das Weiterblättern', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await openComic(page, 'Alpha 01');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await expect(shelf(page)).toHaveCount(0);
  await expect(card(page, 'Alpha 01').locator('.card-label')).toHaveText('Band 1');
  // fertig gelesen und danach nur hineingesehen: bleibt gelesen
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Als gelesen markieren' }).click();
  await openComic(page, 'Alpha 01');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await expect(card(page, 'Alpha 01').locator('.done')).toBeVisible();
});

test('Einzelheft ohne Nummer: Name unter dem Cover, Lesestand für VoiceOver', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz', 'Zwischenspiel.cbz']);
  await expect(page.locator('.sgroup.oneshot .group-title')).toHaveText('Einzelband');
  await expect(card(page, 'Zwischenspiel').locator('.card-label')).toHaveText('Zwischenspiel');
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Als gelesen markieren' }).click();
  await expect(card(page, 'Alpha 01').getByRole('button', { name: 'Alpha 01 öffnen' })).toHaveAccessibleDescription('Gelesen');
});

test('Einlesen lässt sich abbrechen', async ({ page }) => {
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { return this.size === 8 && window.__hang ? (window.__hang = false, new Promise(() => {})) : read.call(this); };
    window.__hang = true;
  });
  await page.locator('#picker').setInputFiles([await comicFile('Haengt.cbz'), await comicFile('Geht.cbz', { pages: 7 })]);
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.locator('#progress')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Einlesen abgebrochen. 0 neu eingelesen.');
  await expect(page.locator('.card')).toHaveCount(0);
});

test('Öffnen scheitert: deutscher Text und „Erneut versuchen“', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.evaluate(() => {
    window.__read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { return Promise.reject(new DOMException('The object can not be found here.', 'NotReadableError')); };
  });
  await page.getByRole('button', { name: 'Alpha 01 öffnen', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('nicht geladen oder offline');
  await page.evaluate(() => { Blob.prototype.arrayBuffer = window.__read; });
  await page.locator('#toast').getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.locator('#reader')).toBeVisible();
});

test('Fenster mit Eingabe heißt der Knopf „Abbrechen“, die erste Reader-Hilfe ist kurz', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  await page.getByRole('menuitem', { name: /Serie ändern/ }).click();
  await page.getByRole('dialog', { name: 'Serie ändern' }).getByRole('button', { name: 'Abbrechen' }).click();
  await page.evaluate(() => localStorage.removeItem('cr.helpSeen'));
  await openComic(page, 'Alpha 01');
  await expect(page.locator('#reader .help')).toContainText('nächste Band');
  await expect(page.locator('#reader .help-list')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verstanden' }).click();
  await showBars(page);
  await page.getByRole('button', { name: 'Hilfe zur Bedienung' }).click();
  await expect(page.locator('#reader .help-list')).toBeVisible();
});
