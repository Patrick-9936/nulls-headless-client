// Глобальные объекты, которые проект ставит и читает через global/globalThis.
// Файл — глобальный скрипт (без import/export), поэтому объявления видны во всех модулях.

// Логгер проекта. Методы необязательны: тесты и утилиты часто подменяют
// global.Debugger частичными объектами ({ info, warn, error }) и вызывают
// методы через опциональную цепочку (globalThis.Debugger?.warn?.(...)).
interface DebuggerLike {
  warn?: (...args: unknown[]) => unknown;
  info?: (...args: unknown[]) => unknown;
  error?: (...args: unknown[]) => unknown;
  fatal?: (...args: unknown[]) => never;
  [key: string]: unknown;
}

// eslint-disable-next-line no-var
declare var Debugger: DebuggerLike | undefined;

// Вендорный порт TweetNaCl (Crypto/NaClNative19.ts) обращается к self.
// eslint-disable-next-line no-var
declare var self: typeof globalThis | undefined;

declare namespace NodeJS {
  interface Process {
    __nullsQuiet?: boolean;
  }
}
