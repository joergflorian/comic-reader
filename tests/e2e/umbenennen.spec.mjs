import { test, expect } from './app.mjs';
import { png } from '../fixtures.mjs';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import yazl from 'yazl';

// Größer als die Schwelle der Umbenennungs-Erkennung und je Datei verschieden groß
const big = n => new Promise((res, rej) => {
  const z = new yazl.ZipFile(), parts = [];
  z.addBuffer(png(200, 300, [60, 120, 180]), 'p0.png');
  z.addBuffer(randomBytes(70000 + n * 1000), 'fuell.bin', { compress: false });
  z.end();
  z.outputStream.on('data', d => parts.push(d)).on('end', () => res(Buffer.concat(parts))).on('error', rej);
});

test('Entfernt bleibt entfernt, auch wenn die Datei umbenannt wird', async ({ page }, info) => {
  const dir = info.outputPath('Comics');
  mkdirSync(dir, { recursive: true });
  for (const [i, name] of ['Alpha.cbz', 'Beta.cbz', 'Gamma.cbz'].entries()) writeFileSync(`${dir}/${name}`, await big(i));
  await page.locator('#folderPicker').setInputFiles(dir);
  await expect(page.locator('.card')).toHaveCount(3);
  await page.getByRole('button', { name: 'Beta: Menü' }).click();
  await page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
  renameSync(`${dir}/Beta.cbz`, `${dir}/Beta neu.cbz`);
  await page.reload();
  await page.locator('#folderPicker').setInputFiles(dir);
  await expect(page.locator('#toast')).toContainText('2 Comics verbunden');
  await expect(page.locator('.card')).toHaveCount(2);
});
