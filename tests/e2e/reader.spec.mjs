import { test, expect, library, openComic, showBars } from './app.mjs';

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
  await page.getByRole('button', { name: 'Weiter mit Alpha 02' }).click();
  await expect(page.locator('#reader .title .main')).toHaveText('Alpha 02');
});

test('Nächster Band: wer währenddessen zurückgeht, bleibt in der Bibliothek', async ({ page }) => {
  await library(page);
  await openComic(page, 'Alpha 01');
  await page.keyboard.press('End');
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
