// Comics loswerden: am PC löscht die App die Datei, sonst merkt man sie vor und löscht im Dateimanager.
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { test, expect, library, comicFile, card } from './app.mjs';

const NAMES = ['Alpha 01.cbz', 'Alpha 02.cbz', 'Beta.cbz'];
const menu = (page, title) => card(page, title).getByRole('button', { name: `${title}: Menü` }).click();
const more = page => page.getByRole('button', { name: 'Mehr', exact: true }).click();
// Ersatz für das Teilen-Menü: merkt sich, was die App teilen wollte
const fakeShare = page => page.addInitScript(() => { navigator.share = data => { window.shared = data; return Promise.resolve(); }; });

/** Am PC: Ordner „Comics“ im privaten Speicher des Browsers, mit echtem Zugriff und ohne Dialog. */
async function connectFolder(page) {
  const files = await Promise.all(NAMES.map((n, i) => comicFile(n, { pages: 6 + i })));
  await page.evaluate(async list => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('Comics', { create: true });
    for (const [name, b64] of list) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
      await w.close();
    }
    window.dir = dir;
    window.showDirectoryPicker = async () => dir;
  }, files.map(f => [f.name, f.buffer.toString('base64')]));
  await page.getByRole('button', { name: 'Ordner wählen' }).click();
  await expect(page.locator('.card')).toHaveCount(3);
}
const inFolder = page => page.evaluate(async () => { const names = []; for await (const k of window.dir.keys()) names.push(k); return names.sort(); });

test('PC: „Datei löschen“ entfernt nach der Rückfrage die Datei aus dem Ordner', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  await connectFolder(page);
  await menu(page, 'Beta');
  await expect(page.getByRole('menuitem', { name: /vormerken/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Datei löschen …' }).click();
  const sheet = page.getByRole('dialog', { name: 'Datei löschen' });
  await expect(sheet).toContainText('Beta.cbz');
  await expect(sheet).toContainText('nicht in den Papierkorb');
  await sheet.getByRole('button', { name: 'Abbrechen' }).click();
  expect(await inFolder(page)).toContain('Beta.cbz');
  await menu(page, 'Beta');
  await page.getByRole('menuitem', { name: 'Datei löschen …' }).click();
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(page.locator('.card')).toHaveCount(2);
  await expect(page.locator('#toast')).toContainText('gelöscht');
  expect(await inFolder(page)).toEqual(['Alpha 01.cbz', 'Alpha 02.cbz']);
  await page.reload();
  await expect(page.locator('.card')).toHaveCount(2);
});

test('PC: mehrere Dateien aus der Auswahl löschen; Comics von außerhalb des Ordners bieten es nicht an', async ({ page }, info) => {
  test.skip(info.project.name !== 'windows', 'nur am PC');
  await connectFolder(page);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await page.getByRole('button', { name: 'Alpha 01 auswählen' }).click();
  await page.getByRole('button', { name: 'Alpha 02 auswählen' }).click();
  await page.getByRole('button', { name: 'Datei löschen' }).click();
  await page.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(page.locator('.card')).toHaveCount(1);
  expect(await inFolder(page)).toEqual(['Beta.cbz']);
  await page.locator('#picker').setInputFiles([await comicFile('Gamma.cbz', { pages: 9 }), await comicFile('Delta.cbz', { pages: 10 })]);
  await expect(page.locator('.card')).toHaveCount(3);
  await menu(page, 'Gamma');
  await expect(page.getByRole('menuitem', { name: 'Aus Bibliothek entfernen' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Datei löschen …' })).toHaveCount(0);
});

test('Ohne Schreibrecht: vormerken, Liste unter „Mehr“, nach dem Löschen verschwindet das Comic', async ({ page }, info) => {
  test.skip(info.project.name === 'windows', 'am PC löscht die App selbst');
  await fakeShare(page);
  await page.reload();
  const dir = info.outputPath('Comics');
  mkdirSync(dir, { recursive: true });
  for (const [i, name] of NAMES.entries()) writeFileSync(`${dir}/${name}`, (await comicFile(name, { pages: 6 + i })).buffer);
  const chooseFolder = async () => { await page.locator('#folderPicker').setInputFiles(dir); };
  await chooseFolder();
  await expect(page.locator('.card')).toHaveCount(3);

  await menu(page, 'Beta');
  await expect(page.getByRole('menuitem', { name: 'Datei löschen …' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Zum Löschen vormerken' }).click();
  await expect(card(page, 'Beta').getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toBeVisible();
  await more(page);
  await page.getByRole('menuitem', { name: /Zum Löschen vorgemerkt/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Zum Löschen vorgemerkt' });
  await expect(sheet).toContainText('Beta.cbz');
  const run = sheet.getByRole('button', { name: 'Mit Kurzbefehl löschen' });
  if (['ipad-quer', 'ipad-hoch', 'iphone'].includes(info.project.name)) {                // Kurzbefehle gibt es nur bei Apple
    await run.click();
    expect(await page.evaluate(() => window.shared)).toEqual({ text: 'Beta.cbz' });
    const install = sheet.getByRole('link', { name: 'Kurzbefehl installieren' });
    await expect(install).toBeHidden();                                       // erst beim Aufklappen: man braucht es einmal
    await sheet.getByRole('button', { name: 'Kurzbefehl einrichten' }).click();
    await expect(install).toHaveAttribute('download', 'Comic-Papierkorb.shortcut');
    const file = await page.request.get(await install.getAttribute('href'));
    expect(file.status()).toBe(200);
    expect((await file.body()).subarray(0, 4).toString()).toBe('AEA1');        // signiert, sonst lehnt iPadOS ihn ab
  } else await expect(run).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Fertig' }).click();

  await chooseFolder();                                                     // Datei noch da: die Vormerkung bleibt
  await expect(page.locator('.card')).toHaveCount(3);
  await expect(card(page, 'Beta').getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toBeVisible();
  rmSync(`${dir}/Beta.cbz`);                                                // „im Dateimanager gelöscht“
  await chooseFolder();
  await expect(page.locator('.card')).toHaveCount(2);
  await expect(page.locator('#toast')).toContainText('gelöschte Datei');
});

test('Ohne Schreibrecht: Auswahl vormerken und zurücknehmen', async ({ page }, info) => {
  test.skip(info.project.name === 'windows', 'am PC löscht die App selbst');
  await library(page);
  await page.getByRole('button', { name: 'Auswählen', exact: true }).click();
  await page.getByRole('button', { name: 'Alpha 01 auswählen' }).click();
  await page.getByRole('button', { name: 'Beta auswählen' }).click();
  await page.getByRole('button', { name: 'Vormerken' }).click();
  await expect(page.getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toHaveCount(2);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toHaveCount(0);
});

test('Kurzbefehl bekommt den Pfad im Comic-Ordner, auch aus Unterordnern und ohne Verbindung', async ({ page }, info) => {
  test.skip(!['ipad-quer', 'ipad-hoch', 'iphone'].includes(info.project.name), 'nur Apple');
  await fakeShare(page);
  await page.reload();
  const dir = info.outputPath('Comics');
  mkdirSync(`${dir}/Serie A`, { recursive: true });
  writeFileSync(`${dir}/Serie A/Alpha 01.cbz`, (await comicFile('Alpha 01.cbz', { pages: 6 })).buffer);
  writeFileSync(`${dir}/Beta.cbz`, (await comicFile('Beta.cbz', { pages: 7 })).buffer);
  await page.locator('#folderPicker').setInputFiles(dir);
  await expect(page.locator('.card')).toHaveCount(2);
  await menu(page, 'Alpha 01');
  await page.getByRole('menuitem', { name: 'Zum Löschen vormerken' }).click();
  const text = async () => {
    await more(page);
    await page.getByRole('menuitem', { name: /Zum Löschen vorgemerkt/ }).click();
    await page.getByRole('button', { name: 'Mit Kurzbefehl löschen' }).click();
    return page.evaluate(() => window.shared.text);
  };
  expect(await text()).toBe('Serie A/Alpha 01.cbz');
  await page.reload();
  expect(await text()).toBe('Serie A/Alpha 01.cbz');
});

test('Nach dem Kurzbefehl: bestätigen nimmt das Comic aus der Bibliothek, „Rückgängig“ holt es zurück', async ({ page }, info) => {
  test.skip(!['ipad-quer', 'ipad-hoch', 'iphone'].includes(info.project.name), 'nur Apple');
  await fakeShare(page);
  await page.reload();
  await library(page);
  await menu(page, 'Beta');
  await page.getByRole('menuitem', { name: 'Zum Löschen vormerken' }).click();
  await more(page);
  await page.getByRole('menuitem', { name: /Zum Löschen vorgemerkt/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Zum Löschen vorgemerkt' });
  const yes = sheet.getByRole('button', { name: 'Ja, aus der Bibliothek entfernen' });
  await expect(yes).toHaveCount(0);                                         // erst nach dem Übergeben
  await sheet.getByRole('button', { name: 'Mit Kurzbefehl löschen' }).click();
  await yes.click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.card')).toHaveCount(2);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.locator('.card')).toHaveCount(3);
  await expect(card(page, 'Beta').getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toBeVisible();
  await expect(card(page, 'Beta')).not.toHaveClass(/offline/);                  // gleich wieder lesbar
});

test('Ein anderer Ordner mit gleichem Namen verwirft keine Vormerkung', async ({ page }, info) => {
  test.skip(info.project.name === 'windows', 'am PC löscht die App selbst');
  const make = async (where, names) => {
    const dir = info.outputPath(where, 'Comics');
    mkdirSync(dir, { recursive: true });
    for (const [i, name] of names.entries()) writeFileSync(`${dir}/${name}`, (await comicFile(name, { pages: 6 + i })).buffer);
    return dir;
  };
  const own = await make('a', NAMES), other = await make('b', ['Gamma.cbz', 'Delta.cbz']);
  await page.locator('#folderPicker').setInputFiles(own);
  await expect(page.locator('.card')).toHaveCount(3);
  await menu(page, 'Beta');
  await page.getByRole('menuitem', { name: 'Zum Löschen vormerken' }).click();
  await page.reload();
  await page.locator('#folderPicker').setInputFiles(other);
  await expect(page.locator('.card')).toHaveCount(5);
  await expect(card(page, 'Beta').getByRole('img', { name: 'Zum Löschen vorgemerkt' })).toBeVisible();
});
