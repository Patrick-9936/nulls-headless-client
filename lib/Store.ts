// Чтение/атомарная запись JSON-файлов состояния. Ошибки ФС и парсинга
// приводятся к контракту lib/Errors (STORE_CORRUPT / PERMISSION_DENIED / FILESYSTEM_ERROR).
import fs = require('node:fs');
import path = require('node:path');
import errors = require('./Errors');
const { AppError, codes, fromFilesystem } = errors;

// Читает JSON. Битый файл — STORE_CORRUPT с исходным текстом JSON.parse в message.
function read<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw fromFilesystem(error, { file, operation: 'read' });
  }
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new AppError(codes.STORE_CORRUPT, error instanceof Error ? error.message : String(error), {
      cause: error,
      details: { file, cause: error instanceof Error ? error.message : String(error), operation: 'parse' },
    });
  }
}

// Атомарная запись: временный файл 0600 + rename. Ошибки ФС получают
// PERMISSION_DENIED/FILESYSTEM_ERROR, message остаётся прежним.
function write(file: string, value: unknown): void {
  // Ошибка сериализации (цикл, BigInt) остаётся TypeError вызывающего кода.
  const payload = JSON.stringify(value, null, 2) + '\n';
  const temporary = `${file}.tmp-${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, payload, { mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {}
    throw fromFilesystem(error, { file, operation: 'write' });
  }
}

export = { read, write };
