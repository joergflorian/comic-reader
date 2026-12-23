import { test, expect, library, card, openComic, showBars, pickFiles, comicFile } from './app.mjs';

test('Einlesen: Serien werden gruppiert, Lesestand überlebt das Neuladen', async ({ page }) => {
  await library(page);
  await expect(page.locator('.group-title')).toContainText(['Alpha', 'Einzelband']);
  await openComic(page, 'Beta');
  await showBars(page);
  await page.getByRole('slider', { name: 'Seite' }).fill('4');
  await expect(page.locator('.pos')).toContainText('4');
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await expect(card(page, 'Beta').locator('.card-label')).toContainText('S. 4');
  await page.reload();
  await expect(card(page, 'Beta').locator('.card-label')).toContainText('S. 4');
  await expect(page.locator('#infobar')).toContainText('Ordner nicht verbunden');
});

test('Einlesen: defekte Datei steht in der Liste, die Meldung nennt „Mehr“', async ({ page }) => {
  await pickFiles(page, [await comicFile('Gut.cbz'), { name: 'Kaputt.cbz', mimeType: 'application/zip', buffer: Buffer.from('kein Archiv, nur Text') }]);
  await expect(page.locator('#toast')).toContainText('1 Comic nicht lesbar');
  await expect(page.locator('#toast')).toContainText('nicht lesbar');
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Nicht lesbare Dateien/ }).click();
  await expect(page.getByRole('dialog', { name: 'Nicht lesbare Dateien' })).toContainText('Kaputt.cbz');
});

test('Einlesen: hängende Datei zeigt den iCloud-Hinweis und lässt sich überspringen', async ({ page }) => {
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { return this.size === 8 && window.__hang ? (window.__hang = false, new Promise(() => {})) : read.call(this); };
    window.__hang = true;                     // genau das erste Lesen des Dateikopfs bleibt stehen
  });
  await page.locator('#picker').setInputFiles([await comicFile('Haengt.cbz'), await comicFile('Geht.cbz', { pages: 7 })]);
  await expect(page.locator('.progress-text')).toContainText(/Wird aus iCloud geladen|Datei wird geladen/, { timeout: 10000 });
  await page.getByRole('button', { name: 'Überspringen' }).click();
  await expect(card(page, 'Geht')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('übersprungen');
  await expect(page.locator('.card')).toHaveCount(1);
});

test('Filter „Neu“: nach dem letzten neuen Comic ist die Liste nicht leer', async ({ page }) => {
  await library(page);
  await pickFiles(page, [await comicFile('Neu.cbz', { pages: 9 }), await comicFile('Alpha 01.cbz', { pages: 6 })]);
  await page.locator('#filters').getByRole('button', { name: /^Neu/ }).click();
  await expect(page.locator('.card')).toHaveCount(1);
  await openComic(page, 'Neu');
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await expect(page.locator('#filters').getByRole('button', { name: /^Alle/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.card')).toHaveCount(4);
});

test('Gruppen: der Einklappen-Knopf zählt ausgeblendete Gruppen nicht mit', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta 01.cbz', 'Beta 02.cbz']);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await page.locator('.sgroup', { hasText: 'Beta' }).getByRole('button', { name: 'Alle wählen' }).click();
  await page.getByRole('button', { name: 'Als gelesen', exact: true }).click();
  await page.locator('#viewBtn').click();
  await page.getByRole('button', { name: /^Gelesene Comics/ }).click();
  await page.getByRole('button', { name: 'Ausblenden', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.locator('.group-title', { hasText: 'Alpha' }).click();
  await expect(page.locator('#foldBtn')).toHaveAttribute('aria-label', 'Alle aufklappen');
});

test('Darstellung: Listenansicht und Erscheinungsbild bleiben gespeichert', async ({ page }) => {
  await library(page);
  await page.locator('#viewBtn').click();
  await page.getByRole('button', { name: /^Anordnung/ }).click();
  await page.getByRole('button', { name: 'Liste', exact: true }).click();
  await page.getByRole('button', { name: /^Hell\/Dunkel/ }).click();
  await page.getByRole('button', { name: 'Hell', exact: true }).click();
  await page.reload();
  await expect(page.locator('.list').first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('Sicherung: nach dem Neuladen gilt sie nicht fälschlich als veraltet', async ({ page }) => {
  await library(page, ['Zeta.cbz', 'Alpha.cbz']);
  await openComic(page, 'Zeta');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press('ArrowRight');       // nur ansehen speichert nichts
  await expect(page.locator('.pos')).toHaveText(/^2/);
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  // Erst nur der Punkt an „Mehr“, die Hinweiszeile erst nach zwei Wochen ohne Sicherung
  await expect(page.locator('#settingsBtn')).toHaveClass(/dot/);
  await expect(page.locator('#infobar')).toBeHidden();
  await page.evaluate(() => {
    navigator.share = undefined; navigator.canShare = undefined;
    delete window.showSaveFilePicker;                              // hier zählt der Download
    localStorage.setItem('cr.backupSince', String(Date.now() - 15 * 864e5));
  });
  await page.locator('#filters').getByRole('button', { name: /^Alle/ }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Sichern', exact: true }).click();
  await download;
  await page.reload();
  await expect(page.locator('.card')).toHaveCount(2);
  await expect(page.locator('#settingsBtn')).not.toHaveClass(/dot/);
});

test('Teilweise verbunden: „Welche?“ listet die Comics ohne Datei und entfernt sie', async ({ page }) => {
  await library(page);
  await page.reload();
  const bar = page.locator('#infobar');
  await expect(bar).toContainText('Ordner nicht verbunden');
  await expect(bar.getByRole('button', { name: 'Welche?' })).toHaveCount(0);       // nichts verbunden: es wären alle
  await pickFiles(page, [await comicFile('Alpha 01.cbz', { pages: 6 }), await comicFile('Beta.cbz', { pages: 8 })]);
  await expect(bar).toContainText('1 von 3 Comics hat keine verbundene Datei');
  await bar.getByRole('button', { name: 'Welche?' }).click();
  const sheet = page.getByRole('dialog', { name: 'Comics ohne Datei' });
  await expect(sheet).toContainText('Alpha 02.cbz');
  await expect(sheet).not.toContainText('Beta.cbz');
  await sheet.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(sheet).toBeHidden();                                              // die letzte entfernt: Blatt zu
  await expect(bar.getByRole('button', { name: 'Welche?' })).toHaveCount(0);
  await expect(page.locator('.card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.locator('.card')).toHaveCount(3);
});

test('Lange Listen im Blatt werden nicht abgeschnitten', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  const names = Array.from({ length: 12 }, (_, i) => `Band ${String(i + 1).padStart(2, '0')}.cbz`);
  await library(page, names);
  await page.reload();
  await expect(page.locator('#infobar')).toContainText('Ordner nicht verbunden');
  await pickFiles(page, [await comicFile(names[0], { pages: 6 }), await comicFile(names[1], { pages: 7 })]);
  await page.getByRole('button', { name: 'Welche?' }).click();
  const list = page.getByRole('dialog', { name: 'Comics ohne Datei' }).locator('.chapters');
  expect(await list.evaluate(e => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);   // das Blatt scrollt, nicht die Liste
});

test('iPad: Beim Öffnen der Ordnerwahl steht der Hinweis auf iCloud, Abbrechen nimmt ihn weg', async ({ page }, info) => {
  test.skip(!['ipad-quer', 'ipad-hoch', 'iphone'].includes(info.project.name), 'nur Apple');
  await library(page);
  await page.reload();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#infobar').getByRole('button', { name: 'Ordner verbinden' }).click();
  await chooser;
  await expect(page.locator('#toast')).toContainText('liegen Dateien noch in iCloud');
  await page.locator('#folderPicker').dispatchEvent('cancel');
  await expect(page.locator('#toast')).toBeHidden();
  await page.locator('#folderPicker').dispatchEvent('click');
  await page.locator('#folderPicker').dispatchEvent('change');                  // leerer Ordner: keine Dateien
  await expect(page.locator('#toast')).toBeHidden();
});

test('„Alle entfernen“ fragt nach: Abbrechen behält, Bestätigen entfernt', async ({ page }) => {
  await library(page, ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta.cbz', 'Gamma.cbz']);
  await page.reload();
  await expect(page.locator('#infobar')).toContainText('Ordner nicht verbunden');
  await pickFiles(page, [await comicFile('Alpha 01.cbz', { pages: 6 }), await comicFile('Alpha 02.cbz', { pages: 7 })]);
  const open = () => page.getByRole('button', { name: 'Welche?' }).click();
  await open();
  await page.getByRole('button', { name: 'Alle 2 entfernen' }).click();
  const ask = page.getByRole('dialog', { name: '2 Comics entfernen?' });
  await ask.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.locator('.card')).toHaveCount(4);
  await open();
  await page.getByRole('button', { name: 'Alle 2 entfernen' }).click();
  await ask.getByRole('button', { name: '2 Comics entfernen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
});
