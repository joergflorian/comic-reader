import { test, expect, library, openComic, showBars, pickFiles } from './app.mjs';
import { png } from '../fixtures.mjs';
import yazl from 'yazl';

const pos = page => page.locator('.pos');

test('Blättern mit Tasten und Randtippen', async ({ page, isMobile }) => {
  await library(page);
  await openComic(page, 'Beta');
  await expect(pos(page)).toHaveText(/^1\b/);
  const box = await page.locator('#reader .stage').boundingBox();
  await page.mouse.click(box.x + box.width * 0.92, box.y + box.height / 2);
  await expect(pos(page)).not.toHaveText(/^1\b/);
  await page.keyboard.press('Home');
  await expect(pos(page)).toHaveText(/^1\b/);
});

test('Letzte Seite bietet den nächsten Band an und öffnet ihn', async ({ page }) => {
  await library(page);
  await openComic(page, 'Alpha 01');
  await page.keyboard.press('End');
  await expect(pos(page)).toHaveText(/^6\b/);
  await expect(page.locator('.next-tab')).toBeHidden();       // erst ein Tipp auf der letzten Seite holt die Karte
  const box = await page.locator('#reader .stage').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByRole('button', { name: 'Weiter mit Alpha 02' }).click();
  await expect(page.locator('#reader .title .main')).toHaveText('Alpha 02');
});

test('Nächster Band: wer währenddessen zurückgeht, bleibt in der Bibliothek', async ({ page }) => {
  await library(page);
  await openComic(page, 'Alpha 01');
  await page.keyboard.press('End');
  await expect(pos(page)).toHaveText(/^6\b/);
  await page.keyboard.press('ArrowRight');
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      if (this.size !== 8 || window.__release) return read.call(this);
      return new Promise(resolve => { window.__release = () => resolve(read.call(this)); });
    };
  });
  await page.getByRole('button', { name: 'Weiter mit Alpha 02' }).click();
  await showBars(page);
  await page.getByRole('button', { name: 'Zurück zur Bibliothek' }).click();
  await page.evaluate(() => window.__release());
  await page.waitForTimeout(500);                       // Zeit, in der sich der Reader fälschlich wieder öffnen würde
  await expect(page.locator('#reader')).toBeHidden();
  await expect(page.locator('#library')).toBeVisible();
});

test('Ein Comic, das nicht lädt, sperrt die anderen nicht', async ({ page }) => {
  await library(page);
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    let first = true;
    Blob.prototype.arrayBuffer = function () { if (this.size === 8 && first) { first = false; return new Promise(() => {}); } return read.call(this); };
  });
  await page.getByRole('button', { name: 'Alpha 01 öffnen', exact: true }).click();
  await openComic(page, 'Beta');
  await expect(page.locator('#reader .title .main')).toHaveText('Beta');
});

test('Hilfe blendet die Karte „Nächster Band“ aus', async ({ page }) => {
  await library(page);
  await openComic(page, 'Alpha 01');
  await page.keyboard.press('End');
  await expect(pos(page)).toHaveText(/^6\b/);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.next-tab')).toBeVisible();
  await showBars(page);
  await page.getByRole('button', { name: 'Hilfe zur Bedienung' }).click();
  await expect(page.locator('.next-tab')).toBeHidden();
});

test('Kapitelliste schließt mit Escape', async ({ page }) => {
  const zip = new yazl.ZipFile(), parts = [];
  for (let p = 0; p < 6; p++) zip.addBuffer(png(200, 300, [60, 120, 180]), `${p < 3 ? 'Kapitel 1' : 'Kapitel 2'}/p${p}.png`);
  zip.end();
  const buffer = await new Promise((res, rej) => zip.outputStream.on('data', d => parts.push(d)).on('end', () => res(Buffer.concat(parts))).on('error', rej));
  await pickFiles(page, [{ name: 'Kapitelband.cbz', mimeType: 'application/zip', buffer }]);
  await expect(page.locator('#reader .content img').first()).toBeVisible();      // eine einzeln gewählte Datei geht gleich auf
  await showBars(page);
  await page.locator('.tile', { hasText: 'Kapitel' }).click();
  await expect(page.locator('.chapter').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.chapter').first()).toBeHidden();
  await expect(page.locator('#reader')).toBeVisible();         // nur die Liste, nicht gleich das Comic
});
