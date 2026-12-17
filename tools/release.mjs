#!/usr/bin/env node
// Setzt die Version an einer Stelle (package.json) und zieht sie in alle Dateien nach.
//
//   node tools/release.mjs            nächste Veröffentlichung als Release Candidate: 1.0.30 RC -> 1.0.31 RC
//   node tools/release.mjs --final    Release Candidate abschließen: 1.0.31 RC -> 1.0.32 (ohne RC)
//   node tools/release.mjs --minor    nächster Meilenstein: 1.0.31 RC -> 1.1.0 RC
//   node tools/release.mjs --major    nächste Hauptversion: 1.1.0 RC -> 2.0.0 RC
//   node tools/release.mjs --same     nichts hochzählen, nur Dateien abgleichen
//
// Schreibt package.json, src/version.js (Anzeige in der App), den Cache-Namen in sw.js und ergänzt CHANGELOG.md mit den Commit-Titeln
// seit dem letzten Tag "v*". Anschließend: committen und mit "git tag v<version>" markieren (die Ausgabe nennt den Befehl).
// Zählweise: Hauptversion.Meilenstein.Veröffentlichung, Zusatz " RC" bis zur Freigabe. Die letzte Zahl zählt jede Veröffentlichung. Eine neue Version ändert den Cache-Namen des
// Service Workers, dadurch holen sich geöffnete Apps das Update.

import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = p => path.join(root, p);
const args = new Set(process.argv.slice(2));
const KNOWN = ['--major', '--minor', '--final', '--same'];
const unknown = [...args].filter(a => !KNOWN.includes(a));
if (unknown.length) { console.error(`Unbekannte Option: ${unknown.join(' ')}. Erlaubt: ${KNOWN.join(' ')}`); process.exit(1); }

// Zuerst prüfen, dann schreiben: bei einem Fehler bleibt die Version unverändert (sonst würde ein zweiter Lauf erneut hochzählen)
const srcFiles = fs.readdirSync(file('src')).filter(f => f.endsWith('.js')).map(f => `src/${f}`);
for (const f of [...srcFiles, 'sw.js']) {
  try { cp.execFileSync(process.execPath, ['--check', file(f)], { stdio: 'pipe' }); } catch (e) { console.error(`Syntaxfehler in ${f}:\n${e.stderr}`); process.exit(1); }
}
const swText = fs.readFileSync(file('sw.js'), 'utf8');
const assetList = (/const ASSETS = \[([\s\S]*?)\];/.exec(swText) || [, ''])[1];
const assets = [...assetList.matchAll(/'([^']+)'/g)].map(x => x[1]);
const missingInList = srcFiles.filter(f => !assets.includes(f) && f !== 'src/version.js');
const missingOnDisk = assets.filter(a => a !== './' && !fs.existsSync(file(a)));
if (missingInList.length || missingOnDisk.length) {
  console.error(`sw.js ASSETS stimmt nicht: ${missingInList.length ? 'fehlt in der Liste: ' + missingInList.join(', ') : ''} ${missingOnDisk.length ? 'Datei fehlt: ' + missingOnDisk.join(', ') : ''}`);
  process.exit(1);
}
if (!/const CACHE = '[^']*';/.test(swText)) { console.error('sw.js: Zeile "const CACHE = ..." nicht gefunden'); process.exit(1); }
const git = a => { try { return cp.execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

const pkg = JSON.parse(fs.readFileSync(file('package.json'), 'utf8'));
const m = /^(\d+)\.(\d+)\.(\d+)(?:-(rc))?$/.exec(pkg.version);
if (!m) { console.error(`package.json: Version "${pkg.version}" nicht lesbar (erwartet z. B. 1.30.0-rc)`); process.exit(1); }
let major = +m[1], minor = +m[2], patch = +m[3], rc = !!m[4];
if (args.has('--major')) { major++; minor = 0; patch = 0; rc = true; }
else if (args.has('--minor')) { minor++; patch = 0; rc = true; }
else if (args.has('--final')) { patch++; rc = false; }
else if (!args.has('--same')) { patch++; rc = true; }

const num = `${major}.${minor}.${patch}`;
const label = `${num}${rc ? ' RC' : ''}`;
const semver = `${num}${rc ? '-rc' : ''}`;
const today = new Date();
const p2 = n => String(n).padStart(2, '0');
const iso = `${today.getFullYear()}-${p2(today.getMonth() + 1)}-${p2(today.getDate())}`;      // lokales Datum, überall dasselbe
const de = `${p2(today.getDate())}.${p2(today.getMonth() + 1)}.${today.getFullYear()}`;

pkg.version = semver;
fs.writeFileSync(file('package.json'), JSON.stringify(pkg, null, 2) + '\n');
if (fs.existsSync(file('package-lock.json'))) {
  const lock = JSON.parse(fs.readFileSync(file('package-lock.json'), 'utf8'));
  lock.version = semver;
  if (lock.packages && lock.packages['']) lock.packages[''].version = semver;
  fs.writeFileSync(file('package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
}

fs.writeFileSync(file('src/version.js'), `// Wird von tools/release.mjs geschrieben, nicht von Hand ändern.
export const VERSION = '${num}';
export const STAGE = '${rc ? 'RC' : ''}';
export const VERSION_LABEL = '${label}';
export const RELEASED = '${iso}';
export const VERSION_TEXT = '${label} (${de})';
`);

let sw = fs.readFileSync(file('sw.js'), 'utf8');
sw = sw.replace(/const CACHE = '[^']*';/, `const CACHE = 'comicreader-${semver}';`);
if (!sw.includes("'src/version.js'")) sw = sw.replace("'src/rename.js',", "'src/rename.js', 'src/version.js',");
fs.writeFileSync(file('sw.js'), sw);

if (!args.has('--same') || !fs.existsSync(file('CHANGELOG.md'))) {
  const lastTag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*']);
  const subjects = git(['log', ...(lastTag ? [`${lastTag}..HEAD`] : []), '--reverse', '--pretty=%s']).split('\n').filter(Boolean);
  if (subjects.length) {
    const entry = `## ${label} (${iso})\n\n${subjects.map(s => `- ${s}`).join('\n')}\n\n`;
    const old = fs.existsSync(file('CHANGELOG.md')) ? fs.readFileSync(file('CHANGELOG.md'), 'utf8').replace(/^# [^\n]*\n+/, '') : '';
    fs.writeFileSync(file('CHANGELOG.md'), `# Änderungen\n\n${entry}${old}`);
  }
}

console.log(`Version ${label} (${semver})`);
console.log(`Nächste Schritte: git add -A && git commit -m "Release ${label}" && git tag v${semver} && git push --follow-tags`);
