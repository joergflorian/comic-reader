import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seriesOf, seriesKey, analyzeSeries, volumeNumber } from '../../src/series.js';
import { matchRenames, MIN_RENAME_SIZE } from '../../src/rename.js';
import { buildBackup, fingerprint, parseBackup, mergeBackup } from '../../src/backup.js';
import { scanRar5, buildMiniRar, UnsupportedRarError } from '../../src/rar5.js';
import { bucketOf, whenText, historyGroups, samplePages } from '../../src/history.js';
import { rar4, png } from '../fixtures.mjs';

const comic = (name, extra = {}) => ({ key: `${name}|100`, name, size: 100, title: name, format: 'cbz', pages: 10, page: 0, lastRead: 0, added: 1, ...extra });
const entry = (name, count = 1) => ({ key: seriesKey(name), name, count, pinned: false });

test('Serienname und Bandnummer aus dem Dateinamen', () => {
  assert.equal(seriesOf('Yoko Tsuno 14 - Wotans Feuer.cbr'), 'Yoko Tsuno');
  assert.equal(seriesOf('Hellboy v03 (2020) (Digital).cbz'), 'Hellboy');
  assert.equal(volumeNumber('Inferno #1 (2024).cbz'), 1);
  assert.equal(volumeNumber('Hellboy 03 - Titel.cbz'), 3);
});

test('Vorschlag zum Zusammenführen nennt den gemeinsamen Anfang vollständig', () => {
  const target = names => analyzeSeries(names.map(n => entry(n))).suggestions.map(s => s.target);
  assert.deepEqual(target(['The Walking Dead Tales', 'The Walking Dead Negan']), ['The Walking Dead']);
  assert.deepEqual(target(['Spider-Man Noir Blue', 'Spider-Man Noir Red']), ['Spider-Man Noir']);
});

test('Umbenannte Dateien nur bei eindeutiger Größe', () => {
  const size = MIN_RENAME_SIZE + 5;
  assert.equal(matchRenames([{ key: 'a', size }], [{ name: 'neu', size }]).length, 1);
  assert.equal(matchRenames([{ key: 'a', size }], [{ name: 'x', size }, { name: 'y', size }]).length, 0);
});

test('Sicherung: gleicher Inhalt ergibt gleichen Fingerabdruck, egal in welcher Reihenfolge', () => {
  const a = comic('a.cbz'), b = comic('b.cbz');
  assert.equal(fingerprint(buildBackup([a, b], {})), fingerprint(buildBackup([b, a], {})));
});

test('Sicherung: jüngerer Lesestand gewinnt, älterer überschreibt nichts', () => {
  const local = [comic('a.cbz', { page: 5, lastRead: 200 })];
  const read = data => parseBackup(JSON.stringify(buildBackup(data, {})));
  assert.equal(mergeBackup(local, read([comic('a.cbz', { page: 2, lastRead: 100 })])).updated, 0);
  assert.equal(local[0].page, 5);
  assert.equal(mergeBackup(local, read([comic('a.cbz', { page: 8, lastRead: 300 })])).updated, 1);
  assert.equal(local[0].page, 8);
});

test('Sicherung: entfernte Comics kommen nicht zurück und werden mitgesichert', () => {
  const read = (list, removed) => parseBackup(JSON.stringify(buildBackup(list, {}, 1, removed)));
  // hier entfernt, in der Sicherung noch enthalten
  const here = mergeBackup([], read([comic('a.cbz')]), [{ ...comic('a.cbz'), removed: 5 }]);
  assert.equal(here.added, 0);
  // auf dem anderen Gerät entfernt: Liste wird übernommen, Vorhandenes bleibt
  const other = mergeBackup([comic('b.cbz')], read([], [{ ...comic('b.cbz'), removed: 5 }, { ...comic('c.cbz'), removed: 6 }]));
  assert.deepEqual(other.removed.map(r => r.name), ['c.cbz']);
  assert.equal(other.comics.length, 1);
});

test('Sicherung: fremde Dateien werden abgelehnt', () => {
  assert.throws(() => parseBackup('{'), /kein JSON/);
  assert.throws(() => parseBackup('{"app":"x"}'), /Keine Sicherung/);
});

test('RAR4: Seiten finden und einzeln herauslösen', async () => {
  const pages = [{ name: 'p1.png', data: png() }, { name: 'p2.png', data: png(100, 100) }];
  const file = new Blob([rar4(pages)]);
  const scan = await scanRar5(file);
  assert.deepEqual(scan.entries.map(e => [e.name, e.method]), [['p1.png', 0], ['p2.png', 0]]);
  const e = scan.entries[1];
  const data = Buffer.from(await file.slice(e.dataOffset, e.dataOffset + e.dataSize).arrayBuffer());
  assert.deepEqual(data, pages[1].data);
  assert.equal((await scanRar5(buildMiniRar(file, scan, e))).entries.length, 1);
});

test('RAR4: solide und verschlüsselte Archive werden erklärt abgelehnt', async () => {
  const files = [{ name: 'p1.png', data: png() }];
  await assert.rejects(scanRar5(new Blob([rar4(files, { mainFlags: 0x08 })])), UnsupportedRarError);
  await assert.rejects(scanRar5(new Blob([rar4(files, { fileFlags: 0x04 })])), /Verschlüsselt/);
});

// RAR5 mit unverschlüsselten Kopfdaten: die Verschlüsselung einer Datei steht nur im Extra-Bereich (Record-Typ 1)
function rar5(encrypted) {
  const vint = n => { const out = []; do { let b = n % 128; n = Math.floor(n / 128); out.push(n ? b | 0x80 : b); } while (n); return out; };
  const block = (body) => [0, 0, 0, 0, ...vint(body.length), ...body];
  const name = [...Buffer.from('p1.png')];
  const extra = encrypted ? [...vint(3), ...vint(1), 0, 0] : [];          // Länge, Typ 1 = Verschlüsselung, Daten
  const flags = 0x02 | (extra.length ? 0x01 : 0);
  const file = [...vint(2), ...vint(flags), ...(extra.length ? vint(extra.length) : []), ...vint(4),
    ...vint(0), ...vint(4), ...vint(0), ...vint(0), ...vint(1), ...vint(name.length), ...name, ...extra];
  return new Blob([new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00,
    ...block([...vint(1), ...vint(0), ...vint(0)]), ...block(file), 1, 2, 3, 4, ...block([...vint(5), ...vint(0), ...vint(0)])])]);
}

test('RAR5: Datei wird gelesen, verschlüsselte Datei abgelehnt', async () => {
  assert.equal((await scanRar5(rar5(false))).entries[0].name, 'p1.png');
  await assert.rejects(scanRar5(rar5(true)), /Verschlüsselt/);
});

test('Bandnummer: Zahlen im Serientitel zählen nicht', () => {
  assert.equal(volumeNumber('Orbit 9 01.cbz'), 1);
  assert.equal(volumeNumber('100 Bullets 03 (2001) (Digital).cbr'), 3);
  assert.equal(volumeNumber('X-Men 2099 05.cbz'), 5);
  assert.equal(volumeNumber('Alpha 001-016.cbz'), 1);
  assert.equal(volumeNumber('Inferno01.cbz'), 1);
});

test('Verlauf: Überschriften nach Zeit, neueste zuerst, nur Abgehaktes am Ende', () => {
  const now = new Date(2026, 11, 23, 20, 0).getTime(), at = (y, m, d, h = 12) => new Date(y, m, d, h).getTime();
  assert.equal(bucketOf(at(2026, 11, 23, 1), now), 'Heute');
  assert.equal(bucketOf(at(2026, 11, 22, 23), now), 'Diese Woche');
  assert.equal(bucketOf(at(2026, 10, 30), now), 'November');
  assert.equal(bucketOf(at(2025, 10, 30), now), 'November 2025');
  assert.equal(whenText(at(2026, 11, 22), now), 'gestern');
  assert.equal(whenText(at(2026, 11, 20), now), 'Sonntag');
  assert.equal(whenText(at(2026, 10, 30), now), '30.11.');
  const list = [comic('alt', { lastRead: at(2026, 10, 30) }), comic('haken', { lastRead: at(2026, 11, 23), marked: true }),
    comic('neu', { lastRead: at(2026, 11, 23, 19) }), comic('frueher', { lastRead: at(2026, 11, 23, 8) })];
  assert.deepEqual(historyGroups(list, now).map(([t, items]) => [t, items.map(c => c.name)]),
    [['Heute', ['neu', 'frueher']], ['November', ['alt']], ['Nur abgehakt', ['haken']]]);
});

test('Verlauf: Vorschauseiten über das ganze Heft verteilt', () => {
  assert.deepEqual(samplePages(3), [0, 1, 2]);
  const pages = samplePages(48);
  assert.equal(pages.length, 12);
  assert.equal(new Set(pages).size, 12);
  assert.deepEqual([pages[0], pages.at(-1)], [0, 47]);
});
