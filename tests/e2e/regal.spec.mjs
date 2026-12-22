import { test, expect, library, card, pickFiles, comicFile , openComic, showBars } from './app.mjs';

const NAMES = ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta 01.cbz', 'Beta 02.cbz', 'Beta 03.cbz', 'Gamma.cbz'];

test('Regal: Serien stehen nebeneinander, die Seite läuft nicht seitlich über', async ({ page, viewport }) => {
  if (viewport.width <= 700) { await page.evaluate(() => localStorage.setItem('cr.size', 'l')); await page.reload(); }   // Groß: zwei Spalten
  await library(page, NAMES);
  await expect(page.locator('.group-title')).toHaveText([/Alpha.*2 Bände/, /Beta.*3 Bände/, 'Einzelband']);
  await expect(card(page, 'Beta 02').locator('.card-label')).toHaveText('Band 2');
  if (viewport.width > 700) {      // iPad: alles in einer Reihe, iPhone: zwei Spalten
    const a = await card(page, 'Alpha 01').boundingBox(), b = await card(page, 'Beta 01').boundingBox();
    expect(Math.abs(a.y - b.y)).toBeLessThan(2);                 // gleiche Reihe
    expect(b.x).toBeGreaterThan(a.x + a.width);
  } else {
    await expect(page.locator('.sg-cont')).toContainText('Forts.');   // drei Bände in zwei Spalten
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('Regal: eine Serie zuklappen ergibt einen Stapel, der sich wieder öffnet', async ({ page }) => {
  await library(page, NAMES);
  await page.locator('.group-title', { hasText: 'Beta' }).click();
  await expect(page.locator('.card')).toHaveCount(3);
  await page.getByRole('button', { name: 'Beta aufklappen' }).click();
  await expect(page.locator('.card')).toHaveCount(6);
});

test('Menü am Band: kleines Fenster mit den Aktionen', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  const menu = page.getByRole('dialog', { name: 'Alpha 01' });
  await menu.getByRole('menuitem', { name: 'Als gelesen markieren' }).click();
  await expect(menu).toBeHidden();
  await expect(card(page, 'Alpha 01').getByRole('img', { name: 'Gelesen' })).toBeVisible();
});

test('Entfernen: rückgängig, bleibt beim nächsten Verbinden draußen, lässt sich zurückholen', async ({ page }) => {
  await library(page, NAMES);
  const remove = async () => {
    await page.getByRole('button', { name: 'Gamma: Menü' }).click();
    await page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' }).click();
    await expect(page.locator('.card')).toHaveCount(5);
  };
  await remove();
  await page.locator('#toast').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(card(page, 'Gamma')).toBeVisible();
  await remove();
  await pickFiles(page, await Promise.all(NAMES.map((n, i) => comicFile(n, { pages: 6 + i }))));
  await expect(page.locator('#toast')).toContainText('5 Comics verbunden');
  await expect(page.locator('.card')).toHaveCount(5);
  await page.reload();
  await expect(page.locator('.card')).toHaveCount(5);
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Entfernte Comics/ }).click();
  await page.getByRole('dialog', { name: 'Entfernte Comics' }).getByRole('button', { name: 'Zurückholen' }).click();
  await expect(page.getByRole('dialog', { name: 'Entfernte Comics' })).toContainText('Nichts entfernt');
  await page.keyboard.press('Escape');
  await expect(page.locator('.card')).toHaveCount(6);
});

test('Auswählen: die Aktionen ersetzen die Filterzeile, alles bleibt antippbar', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await expect(page.locator('#filters')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Als gelesen', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Alpha 01 auswählen', exact: true }).click();
  await expect(page.locator('.sel-count')).toHaveText('1 gewählt');
  await page.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(page.locator('.card')).toHaveCount(5);
  await expect(page.locator('#filters')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('entfernt');
});

test('Auswählen: Kopfzeilen und Stapel schalten um und wieder zurück, ohne dass etwas hängen bleibt', async ({ page }) => {
  await library(page, NAMES);
  await page.locator('.group-title', { hasText: 'Beta' }).click();
  const alpha = page.locator('.sgroup', { hasText: 'Alpha' }).first();
  await expect(page.locator('.sg-all').first()).toBeHidden();
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await expect(alpha.locator('.group-title .count')).toBeHidden();
  await alpha.getByRole('button', { name: 'Alle wählen' }).click();
  await expect(alpha.getByRole('button', { name: 'Abwählen' })).toBeVisible();
  await page.getByRole('button', { name: 'Beta auswählen', exact: true }).click();      // zugeklappter Stapel wählt die ganze Serie
  await expect(page.locator('.sel-count')).toHaveText('5 gewählt');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(page.locator('.sg-all').first()).toBeHidden();
  await expect(alpha.locator('.group-title .count')).toHaveText('2 Bände');
  await expect(page.locator('.card.selected, .stack.selected')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Alpha 01: Menü' })).toBeVisible();
  await page.getByRole('button', { name: 'Alpha 01 öffnen', exact: true }).click();
  await expect(page.locator('#reader .title')).toHaveText(/Alpha\s*Band 1/);
});

test('Zurückholen: zweimal schnell getippt bringt das Comic nur einmal zurück', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Gamma: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' }).click();
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Entfernte Comics/ }).click();
  await page.getByRole('button', { name: 'Zurückholen' }).evaluate(b => { b.click(); b.click(); });
  await expect(page.getByRole('dialog', { name: 'Entfernte Comics' })).toContainText('Nichts entfernt');
  await page.keyboard.press('Escape');
  await expect(page.locator('.card')).toHaveCount(6);
});

test('Lang drücken: öffnet nur das Menü, der nächste Tipp öffnet das Comic', async ({ page }) => {
  await library(page, NAMES);
  const open = page.getByRole('button', { name: 'Alpha 01 öffnen', exact: true });
  const box = await open.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.down();
  await expect(page.getByRole('dialog', { name: 'Alpha 01' })).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('#reader')).toBeHidden();
  await page.keyboard.press('Escape');
  await open.click();
  await expect(page.locator('#reader .title')).toHaveText(/Alpha\s*Band 1/);
});

test('Menü: Markieren lässt sich zurücknehmen, die Seite bleibt erhalten', async ({ page }) => {
  await library(page, NAMES);
  await openComic(page, 'Gamma');
  await showBars(page);
  await page.getByRole('slider', { name: 'Seite' }).fill('4');
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await page.getByRole('button', { name: 'Gamma: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Wieder bei Seite 1 beginnen' }).click();
  await expect(page.locator('.shelf-card')).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.locator('.shelf-card')).toContainText('S. 4');
});

test('Nichts gefunden: ein Knopf setzt Suche und Filter zurück', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('searchbox').fill('gibt es nicht');
  await page.getByRole('button', { name: 'Suche und Filter zurücksetzen' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(page.locator('.card')).not.toHaveCount(0);
});

test('Leere Bibliothek: keine Knöpfe ohne Aufgabe', async ({ page }) => {
  await expect(page.locator('#emptyPick')).toBeVisible();
  await expect(page.locator('#viewBtn')).toBeHidden();
  await expect(page.locator('#selectBtn')).toBeHidden();
  await expect(page.getByRole('searchbox')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Mehr', exact: true })).toBeVisible();
});

test('Liste: die Gruppe hat Knöpfe mit Wörtern, die Zeile den kurzen Titel', async ({ page }) => {
  await library(page, ['Alpha 01 (2024) (Digital).cbz', 'Alpha 02 (2024) (Digital).cbz']);
  await page.getByRole('button', { name: 'Darstellung' }).click();
  await page.getByRole('button', { name: /^Anordnung: Raster/ }).click();
  await page.getByRole('button', { name: 'Liste', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Anordnung: Liste/ })).toContainText('AnordnungListe');
  await page.keyboard.press('Escape');
  await expect(page.locator('.group-head .group-action')).toHaveText(['Serie ändern', 'Alle gelesen']);
  await expect(page.locator('.card-title')).toHaveText(['Alpha 01', 'Alpha 02']);
  await expect(page.locator('.card-meta').first()).toHaveText('6 Seiten');
});

test('Hilfe: Themen klappen auf, das Protokoll liegt am Ende', async ({ page }) => {
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Protokoll/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Hilfe' }).click();
  const lesen = page.getByRole('button', { name: 'Lesen', exact: true });
  await expect(page.locator('.help-part strong', { hasText: 'Ordner wählen:' })).toBeVisible();
  await expect(page.locator('.help-part strong', { hasText: 'Blättern:' })).toBeHidden();
  await lesen.click();
  await expect(lesen).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.help-part strong', { hasText: 'Blättern:' })).toBeVisible();
  await page.getByRole('button', { name: /^Protokoll öffnen/ }).click();
  await expect(page.getByRole('dialog', { name: 'Protokoll' })).toBeVisible();
});

test('Reader: gelber Rahmen nur bei Umgestelltem, Kacheln ohne Lücke', async ({ page, viewport }) => {
  await library(page, NAMES);
  await openComic(page, 'Gamma');
  await showBars(page);
  await expect(page.locator('.tile.changed')).toHaveCount(0);
  await page.locator('.tile', { hasText: 'Richtung' }).click();
  await expect(page.locator('.tile.changed')).toHaveText(/Richtung.*nach links/);
  if (viewport.width <= 600) {
    const rows = await page.locator('.tiles').evaluate(t => [...t.children].filter(c => c.offsetParent).map(c => c.getBoundingClientRect()));
    const right = Math.max(...rows.map(r => r.right));
    expect(Math.abs(rows.at(-1).right - right)).toBeLessThan(1);
  }
});

test('Handy: die vier Größen ergeben vier verschiedene Spaltenzahlen', async ({ page, viewport }) => {
  test.skip(viewport.width > 700, 'nur Handy');
  await library(page, NAMES);
  const cols = [];
  for (const name of ['Winzig', 'Klein', 'Mittel', 'Groß']) {
    await page.getByRole('button', { name: 'Darstellung' }).click();
    await page.getByRole('button', { name: /^Größe:/ }).click();
    await page.getByRole('button', { name, exact: true }).click();
    await page.keyboard.press('Escape');
    cols.push(await page.locator('.shelfgrid').evaluate(g => getComputedStyle(g).gridTemplateColumns.split(' ').length));
  }
  expect(cols).toEqual([5, 4, 3, 2]);
});

test('Zurückholen: die Liste steht sofort da, auch wenn das Cover noch lädt', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Gamma: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' }).click();
  await page.evaluate(() => {                                   // Lesen der Datei dauert, wie bei iCloud
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () { return new Promise(r => setTimeout(r, 8000)).then(() => read.call(this)); };
  });
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Entfernte Comics/ }).click();
  await page.getByRole('button', { name: 'Zurückholen' }).click();
  await expect(page.getByRole('dialog', { name: 'Entfernte Comics' })).toContainText('Nichts entfernt', { timeout: 2000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('#libSheet')).toBeHidden();
});

test('iPad im Split View: die Größen bleiben die des iPads', async ({ page, viewport }) => {
  test.skip(viewport.width <= 700, 'nur iPad');
  await page.setViewportSize({ width: 597, height: 834 });
  await library(page, NAMES);
  expect(await page.locator('.shelfgrid').evaluate(g => getComputedStyle(g).gridTemplateColumns.split(' ').length)).toBe(4);
});

test('Weiterlesen: eine einzelne Karte wird am iPad nicht über den ganzen Schirm gezogen', async ({ page, viewport }) => {
  test.skip(viewport.width <= 700, 'nur iPad');
  await library(page, NAMES);
  await openComic(page, 'Gamma');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  const box = await page.locator('.shelf-card').boundingBox();
  expect(box.width).toBeLessThan(viewport.width / 2.5);
});

test('Gruppen aufräumen ohne Vorschläge: kein bildschirmfüllendes leeres Fenster', async ({ page, viewport }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: /Gruppen aufräumen/ }).click();
  const box = await page.getByRole('dialog', { name: 'Gruppen aufräumen' }).boundingBox();
  expect(box.height).toBeLessThan(viewport.height / 2);
});

test('Sortieren wirkt auch bei Gruppierung nach Serie', async ({ page }) => {
  await library(page, NAMES);
  const groups = page.locator('.group-title .name');
  await expect(groups).toHaveText(['Alpha', 'Beta', 'Einzelband']);          // nichts gelesen: nach Namen
  await openComic(page, 'Beta 02');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.pos')).toHaveText(/^2/);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click({ force: true });
  await expect(groups).toHaveText(['Beta', 'Alpha', 'Einzelband']);          // „Zuletzt gelesen“
  await expect(page.locator('.card-label').first()).toContainText('Band 1');   // Bände bleiben nach Nummer
  await page.locator('#viewBtn').click();
  await page.getByRole('button', { name: /^Sortieren/ }).click();
  await page.getByRole('button', { name: 'Name A–Z', exact: true }).click();
  await expect(groups).toHaveText(['Alpha', 'Beta', 'Einzelband']);
});

test('Serie ändern: vorhandene Serien stehen sofort zur Wahl', async ({ page }) => {
  await library(page, NAMES);
  await page.getByRole('button', { name: 'Alpha 01: Menü' }).click();
  await page.getByRole('menuitem', { name: /Serie ändern/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Serie ändern' });
  await expect(sheet.locator('.choice')).toHaveText(['Beta', 'Gamma']);
  await sheet.getByRole('textbox', { name: 'Name der Serie' }).fill('Bet');
  await expect(sheet.locator('.choice')).toHaveText(['Beta']);
});

test('Auswahl „Als gelesen“ lässt sich zurücknehmen', async ({ page }) => {
  await library(page, NAMES);
  await openComic(page, 'Beta 02');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.pos')).toHaveText(/^2/);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click({ force: true });
  await expect(card(page, 'Beta 02').locator('.card-label')).toContainText('S. 2');
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await page.locator('.sgroup', { hasText: 'Beta' }).getByRole('button', { name: 'Alle wählen' }).click();
  await page.getByRole('button', { name: 'Als gelesen', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('3 Comics als gelesen markiert');
  await expect(card(page, 'Beta 02').locator('.done')).toBeVisible();
  await page.locator('#toast').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(card(page, 'Beta 02').locator('.card-label')).toContainText('S. 2');
  await expect(page.locator('.done')).toHaveCount(0);
});
