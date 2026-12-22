import { test, expect, library, openComic, showBars } from './app.mjs';

// Sichtbare Bedienelemente unter 44 px Höhe oder Breite (Maßstab von Apple für Finger)
const tooSmall = (page, scope) => page.locator(scope).evaluate(root => [...root.querySelectorAll('button, input:not([type=file])')]
  .map(el => {
    const r = el.getBoundingClientRect();
    if (!r.width || el.classList.contains('sr') || getComputedStyle(el).visibility === 'hidden') return null;   // .sr: nur für VoiceOver und Tastatur
    const after = getComputedStyle(el, '::after');          // unsichtbar vergrößerte Trefferfläche zählt mit
    const grow = after.content !== 'none' && after.position === 'absolute' ? Math.max(0, -parseFloat(after.top) || 0) + Math.max(0, -parseFloat(after.bottom) || 0) : 0;
    return r.width >= 43.5 && r.height + grow >= 43.5 ? null : `${el.className} „${(el.getAttribute('aria-label') || el.textContent).trim()}“ ${Math.round(r.width)}×${Math.round(r.height)}`;
  }).filter(Boolean));

test('Tippflächen in Bibliothek und Reader sind mindestens 44 px groß', async ({ page }) => {
  await library(page);
  expect(await tooSmall(page, '#library')).toEqual([]);
  await openComic(page, 'Beta');
  await showBars(page);
  expect(await tooSmall(page, '#reader')).toEqual([]);
});

test('Dialog: bekommt den Fokus, sperrt den Hintergrund, gibt den Fokus zurück', async ({ page }) => {
  await library(page);
  const menu = page.getByRole('button', { name: 'Beta: Menü' });
  await menu.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Beta' });
  await expect(dialog).toBeFocused();
  await expect(page.locator('#library')).toHaveAttribute('inert', '');
  await page.keyboard.press('Escape');
  await expect(page.locator('#library')).not.toHaveAttribute('inert', '');
  await expect(menu).toBeFocused();
});

test('Menüs „Darstellung“ und „Mehr“ sperren den Hintergrund nur, solange sie offen sind', async ({ page }) => {
  await library(page);
  for (const [button, role] of [['#viewBtn', 'toolbar'], ['#settingsBtn', 'dialog']]) {
    await page.locator(button).click();
    await expect(page.getByRole(role)).toBeVisible();
    await expect(page.locator('#library')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('#library')).not.toHaveAttribute('inert', '');
  }
});

test('VoiceOver: Seiten haben Namen, Blättern geht ohne Gesten', async ({ page }) => {
  await library(page);
  await openComic(page, 'Beta');
  await expect(page.getByRole('img', { name: 'Seite 1 von 8' })).toBeVisible();
  await page.getByRole('button', { name: 'Nächste Seite' }).dispatchEvent('click');
  await expect(page.getByRole('status').filter({ hasText: /Seite \d/ })).not.toHaveText(/Seite 1 von/);
  await page.getByRole('button', { name: 'Vorherige Seite' }).dispatchEvent('click');
  await expect(page.getByRole('status').filter({ hasText: 'Seite 1 von 8' })).toBeAttached();
});

for (const scheme of ['light', 'dark']) {
  test(`Kontrast im Erscheinungsbild ${scheme}: mindestens 4,5:1`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await library(page);
    const bad = await page.evaluate(() => {
      const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const background = el => { for (let n = el; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.length === 3 || c[3] > 0.8) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
      return [...document.querySelectorAll('#library *, #toast')].filter(el => el.getBoundingClientRect().width && [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())).map(el => {
        const a = lum(rgb(getComputedStyle(el).color)), b = lum(background(el));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        return ratio < 4.5 ? `${el.className} „${el.textContent.trim().slice(0, 30)}“ ${ratio.toFixed(2)}` : null;
      }).filter(Boolean);
    });
    expect(bad).toEqual([]);
  });
}
