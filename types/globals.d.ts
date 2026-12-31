// Глобальные объекты, которые проект ставит и читает через global/globalThis.
// Файл — глобальный скрипт (без import/export), поэтому объявления видны во всех модулях.

interface DebuggerLike {
  warn: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  fatal: (...args: unknown[]) => never;
}

// eslint-disable-next-line no-var
declare var Debugger: DebuggerLike | undefined;

// Вендорный порт TweetNaCl (Crypto/NaClNative19.js) обращается к self.
// eslint-disable-next-line no-var
declare var self: typeof globalThis | undefined;

declare namespace NodeJS {
  interface Process {
    __nullsQuiet?: boolean;
  }
}
