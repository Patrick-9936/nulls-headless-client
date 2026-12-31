#!/usr/bin/env node
'use strict';
// Копирует в dist/ рантайм-ассеты, которые tsc не эмитит: данные, локали, JSON-ресурсы resp,
// документацию для TUI, python/sh-скрипты и шаблон однофайловой сборки.
// Запуск после tsc: node scripts/copy-assets.js [--root <repo>] [--out <dist>]
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

// Файлы и каталоги относительно корня репозитория. Всё, что перечислено, попадает в dist
// с сохранением относительного пути.
const FILES = [
  'config.json',
  'package.json',
  'client-license.bin',
  'docs/features.json',
  'docs/protocol-evidence.json',
  'docs/TUI.md',
  'docs/COMMANDS.md',
  'lib/locales/en.json',
  'lib/locales/ru.json',
  'lib/locales/tr.json',
  'lib/locales/zh.json',
  'lib/resp/resp_fids.json',
  'lib/resp/script.bin',
  'lib/resp/script.new.json',
  'tools/package_release.py',
  'tools/extract_update_apk.py',
  'tools/update-license.sh',
  'tools/single-file.template',
];

const DIRS = ['data', 'scripts', 'tests/fixtures'];

const SKIP_NAMES = new Set(['__pycache__', 'libg.so', '.DS_Store']);

function copyFile(rel) {
  const from = path.join(ROOT, rel);
  if (!fs.existsSync(from)) {
    console.warn(`copy-assets: пропущен отсутствующий ${rel}`);
    return 0;
  }
  const to = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return 1;
}

function copyDir(rel) {
  const from = path.join(ROOT, rel);
  if (!fs.existsSync(from)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP_NAMES.has(entry.name)) continue;
    const childRel = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) count += copyDir(childRel);
    else if (entry.isFile()) count += copyFile(childRel);
  }
  return count;
}

function main() {
  let copied = 0;
  for (const rel of FILES) copied += copyFile(rel);
  for (const rel of DIRS) copied += copyDir(rel);
  console.log(JSON.stringify({ copyAssets: 'ok', out: path.relative(ROOT, DIST), files: copied }));
}

main();
