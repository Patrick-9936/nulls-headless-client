// Разбор argv: --boolean, --key=value, --key value, алиасы (--no-verify, --proxy-pool).
// Возвращает { options, positional }; имена опций переводятся в camelCase.
interface ParsedArgs {
  options: Record<string, unknown>;
  positional: string[];
}

const booleans = new Set([
  'refresh',
  'experimental',
  'once',
  'dump',
  'dry-run',
  'accept',
  'local',
  'after-death',
  'brawl-tv',
  'spectator',
  'disabled',
  'check',
  'watch',
  'verify-login',
  'verify',
  'verify-region',
  'all-regions',
  'club-any-region',
  'auto-update',
  'no-auto-license',
  'license-pool',
  'no-license-pool',
  'license-rotate',
  'mint-license',
  'no-mint-license',
  'all',
  'json',
  'quiet',
  'no-fast',
  'matchmake',
  'blind',
  'no-attack',
  'no-super',
  'gadget',
  'hypercharge',
  'force-super',
  'practice',
  'license-installed',
]);

function parse(argv: string[]): ParsedArgs {
  const options: Record<string, unknown> = {},
    positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) {
      positional.push(item);
      continue;
    }
    const [rawKey, ...inline] = item.slice(2).split('=');
    const raw = rawKey === 'proxy-pool' ? 'proxy-pool-file' : rawKey;
    if (raw === 'no-verify') {
      options.verify = false;
      continue;
    }
    if (raw === 'no-verify-region') {
      options.verifyRegion = false;
      continue;
    }
    const key = raw.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    if (booleans.has(raw)) options[key] = inline.length ? !['false', '0', 'no'].includes(inline.join('=')) : true;
    else {
      const value = inline.length ? inline.join('=') : argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`Для --${raw} нужно значение`);
      options[key] = value;
    }
  }
  for (const key of ['accept', 'familyFriendly', 'disabled']) {
    if (typeof options[key] === 'string') options[key] = !['false', '0', 'no'].includes(options[key] as string);
  }
  if (options.modifiers !== undefined) options.modifiers = String(options.modifiers).split(',').filter(Boolean).map(Number);
  return { options, positional };
}

export = { parse };
