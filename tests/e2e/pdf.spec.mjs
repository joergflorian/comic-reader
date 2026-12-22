import { test, expect, pickFiles, openComic, comicFile } from './app.mjs';
import { pdf } from '../fixtures.mjs';

const pdfFile = (name, opts) => ({ name, mimeType: 'application/pdf', buffer: pdf(opts) });

test('PDF: einlesen, öffnen, blättern (auch hinter den ersten 64 KB)', async ({ page }) => {
  await pickFiles(page, [pdfFile('Heft.pdf', { padding: 300000 }), await comicFile('Beta.cbz')]);
  await expect(page.locator('.card')).toHaveCount(2);                  // erst fertig einlesen, dann weiter
  await openComic(page, 'Heft');
  await expect(page.locator('.pos')).toContainText('/ 3');
  await page.keyboard.press('End');
  await expect(page.getByRole('img', { name: 'Seite 3 von 3' })).toBeVisible();
});

test('PDF: Lesefehler wird gemeldet statt endlos zu warten', async ({ page }) => {
  await pickFiles(page, [pdfFile('Heft.pdf', { padding: 300000 }), await comicFile('Beta.cbz')]);
  await expect(page.locator('.card')).toHaveCount(2);                  // erst fertig einlesen, dann weiter
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {          // Dateianfang lesbar, alles Weitere "nicht geladen"
      if (this.size === 8 || this.size === 65536) return read.call(this);
      return Promise.reject(new DOMException('offline', 'NotReadableError'));
    };
  });
  await page.getByRole('button', { name: 'Heft öffnen', exact: true }).click();
  await expect(page.locator('#toast.error, .page-error:not([hidden])').filter({ hasText: /Heft|Seite/ })).toBeVisible();
});
