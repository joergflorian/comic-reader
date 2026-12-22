// Gemeinsame Schritte der Browser-Tests.
import { test as base, expect } from '@playwright/test';
import { cbz } from '../fixtures.mjs';

export { expect };

// Jeder Test startet mit leerer Bibliothek (eigener Browser-Kontext) und bricht bei JavaScript-Fehlern ab.
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    // „Worker was terminated“ wirft pdf.js in seinem eigenen Worker, wenn ein nicht lesbares PDF wieder geschlossen wird
    // (nur Edge/Chrome). Die App merkt davon nichts, es steht auch nicht in ihrem Protokoll.
    page.on('pageerror', e => { if (e.message !== 'Worker was terminated') errors.push(e.message); });
    await page.addInitScript(() => { localStorage.setItem('cr.helpSeen', '1'); });
    await page.goto('/');
    await expect(page.locator('#version')).toContainText('Version', { timeout: 20000 });      // erster Start von WebKit ist unter Last langsam
    await use(page);
    expect(errors, 'Fehler in der Seite').toEqual([]);
  },
});

export const comicFile = async (name, opts) => ({ name, mimeType: 'application/zip', buffer: await cbz(opts) });

/** Wählt Dateien wie über den Dateidialog. Mehr als eine, sonst öffnet die App das Comic sofort. */
export async function pickFiles(page, files) {
  await page.locator('#picker').setInputFiles(files);
  await expect(page.locator('#progress')).toBeHidden({ timeout: 30000 });
}

export async function library(page, names = ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta.cbz']) {
  await pickFiles(page, await Promise.all(names.map((n, i) => comicFile(n, { pages: 6 + i }))));
  await expect(page.locator('.card')).toHaveCount(names.length);
}

export const card = (page, title) => page.locator('.card', { has: page.getByRole('button', { name: `${title} öffnen`, exact: true }) });

export async function openComic(page, title) {
  await page.getByRole('button', { name: `${title} öffnen`, exact: true }).click();
  await expect(page.locator('#reader .content img').first()).toBeVisible();
}

/** Leisten des Readers sichtbar machen (sie blenden sich nach 2,5 s aus). */
export async function showBars(page) {
  const reader = page.locator('#reader');
  if (await reader.evaluate(r => r.classList.contains('bars-hidden'))) {
    const box = await page.locator('#reader .stage').boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
  await expect(reader).not.toHaveClass(/bars-hidden/);
}
