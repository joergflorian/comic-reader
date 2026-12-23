// Verlauf unter „Gelesen“: Seiten aufklappen und ab dort lesen, ohne den Lesestand zu ändern.
import { test, expect, library, openComic, card } from './app.mjs';

const filter = (page, name) => page.locator('#filters').getByRole('button', { name: new RegExp(`^${name}`) });
const counter = page => page.locator('#reader .pos');

// Escape statt Knopf: die Leisten blenden sich während des Tipps manchmal schon wieder aus
async function closeReader(page) {
  await page.keyboard.press('Escape');
  await expect(page.locator('#reader')).toBeHidden();
}

/** Liest Beta (8 Seiten) bis zum Ende und zeigt den Filter „Gelesen“. */
async function finishBeta(page) {
  await library(page);
  await openComic(page, 'Beta');
  for (let i = 0; i < 12; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(80); }
  await expect(counter(page)).toContainText('8 / 8');
  await closeReader(page);
  await filter(page, 'Gelesen').click();
}

test('Gelesen zeigt den Verlauf; Antippen klappt Seiten auf, ohne den Reader zu öffnen', async ({ page }) => {
  await finishBeta(page);
  await expect(page.locator('.history-head')).toHaveText(['Heute']);
  await expect(page.locator('.card-when')).toContainText('Uhr');
  await expect(page.locator('#foldBtn')).toBeHidden();
  const cover = page.getByRole('button', { name: 'Beta: Seiten zeigen' });
  await cover.click();
  await expect(cover).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#reader')).toBeHidden();
  await expect(page.locator('.strip-page img')).toHaveCount(8);
  await expect(page.locator('.strip').getByRole('status')).toHaveCount(0);       // „Lädt Seiten …“ ist wieder weg
  await expect.poll(() => page.evaluate(async () => (await import('./src/debug.js')).getLog().join('\n'))).toContain('Vorschau: Beta, 8 von 8 Seiten');
  await cover.click();
  await expect(page.locator('.strip')).toHaveCount(0);
});

test('Eine Seite antippen liest ab dort; auch Blättern ändert den Lesestand nicht', async ({ page }) => {
  await finishBeta(page);
  const stored = () => page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('comicreader');
    open.onsuccess = () => {
      const all = open.result.transaction('comics').objectStore('comics').getAll();
      all.onsuccess = () => { const c = all.result.find(x => x.title === 'Beta'); resolve([c.page, c.lastRead]); };
    };
  }));
  const before = await stored();
  await page.getByRole('button', { name: 'Beta: Seiten zeigen' }).click();
  await page.getByRole('button', { name: 'Ab Seite 3 lesen' }).click();
  await expect(counter(page)).toContainText('3');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(counter(page)).not.toContainText('3 /');
  await closeReader(page);
  await expect(page.locator('.strip')).toBeVisible();                 // der Verlauf steht noch so da wie vorher
  await expect(page.locator('.strip-page img')).toHaveCount(8);        // beim Lesen angehalten, danach neu geladen
  await expect(filter(page, 'Angefangen')).toContainText('0');
  expect(await stored()).toEqual(before);
});

test('„Nochmal lesen“ beginnt von vorn und zählt wieder als angefangen', async ({ page }) => {
  await finishBeta(page);
  await page.getByRole('button', { name: 'Beta: Seiten zeigen' }).click();
  await page.getByRole('button', { name: 'Nochmal lesen' }).click();
  await expect(counter(page)).toContainText('1');
  await expect(page.locator('#reader .content img').first()).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(counter(page)).not.toContainText('1 /');
  await closeReader(page);
  await expect(filter(page, 'Angefangen')).toContainText('1');
  await expect(page.locator('.strip')).toHaveCount(0);
});

test('Nur Abgehaktes steht gesondert; ohne Verbindung bietet der Streifen „Ordner verbinden“ an', async ({ page }) => {
  await library(page);
  await card(page, 'Beta').getByRole('button', { name: 'Beta: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Als gelesen markieren' }).click();
  await filter(page, 'Gelesen').click();
  await expect(page.locator('.history-head')).toHaveText(['Nur abgehakt']);
  await page.reload();
  await page.getByRole('button', { name: 'Beta: Seiten zeigen' }).click();
  await expect(page.locator('.strip')).toContainText('verbunden');
  await expect(page.locator('.strip').getByRole('button', { name: 'Ordner verbinden' })).toBeVisible();
  await expect(page.locator('.strip-page')).toHaveCount(0);
});
