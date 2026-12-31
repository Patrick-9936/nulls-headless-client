export {};
// Глобальный логгер: ставит global.Debugger. Используется через globalThis.Debugger
// в LoginOkMessage, Accounts, CLI и TUI. Тип объявлен в types/globals.d.ts.

type Colorizer = (text: string) => string;

interface Colors {
  brightYellow: Colorizer;
  brightCyan: Colorizer;
  brightRed: Colorizer;
}

let colors: Colors;
try {
  colors = require('colors/safe') as Colors;
} catch {
  colors = {
    brightYellow: (x: string) => x,
    brightCyan: (x: string) => x,
    brightRed: (x: string) => x,
  };
}

const logger: DebuggerLike = {
  warn: (...args: unknown[]) => console.log(colors.brightYellow('[WARN]'), ...args),
  info: (...args: unknown[]) => console.log(colors.brightCyan('[INFO]'), ...args),
  error: (...args: unknown[]) => console.log(colors.brightRed('[ERROR]'), ...args),
  fatal: (...args: unknown[]): never => {
    console.log(colors.brightRed('[FATAL]'), ...args);
    process.exit(1);
  },
};

// Присваивание через приведение: глобальное имя Debugger уже объявлено в @types/node
// (namespace node:inspector), поэтому прямая запись в global.Debugger не типизируется.
(globalThis as unknown as { Debugger: DebuggerLike }).Debugger = logger;
