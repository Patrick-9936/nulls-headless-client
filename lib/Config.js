const path = require('node:path');
const Store = require('./Store');

const ROOT = path.resolve(__dirname, '..');

// Секреты (X25519-скаляр, precomputed K, хвост логина) живут в config.local.json,
// который не коммитится. Публичный config.json остаётся описанием протокола.
const LOCAL_FILE = 'config.local.json';
const PUBLIC_FILE = 'config.json';

// Порядок слияния: публичный конфиг → локальный оверрайд → аргументы вызова.
// Отсутствие локального файла — штатная ситуация (чистый клон).
function load(root = ROOT, overrides = {}) {
  return {
    ...Store.read(path.join(root, PUBLIC_FILE), {}),
    ...Store.read(path.join(root, LOCAL_FILE), {}),
    ...overrides,
  };
}

module.exports = { load, LOCAL_FILE, PUBLIC_FILE, ROOT };
