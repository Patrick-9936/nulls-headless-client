#!/usr/bin/env node
export {};
// Точка входа: делегирует в lib/CLI. Ошибки с exitCode/kind обрабатываются здесь.
interface CliError extends Error {
  exitCode?: number;
  kind?: string;
}

const cli = require('./lib/CLI') as { main: () => Promise<void> };

cli.main().catch((error: CliError) => {
  console.error(error.message);
  // lib/CLI уже выставил код (2 для ошибок аргументов); не перетираем его.
  if (!process.exitCode) process.exitCode = error.exitCode || (error.kind === 'input' ? 2 : 1);
});
