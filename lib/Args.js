const { AppError, codes } = require('./Errors');
const booleans = new Set([
  'refresh',
  'experimental',
  'once',
  'create',
  'listen-only',
  'list-cases',
  'rollback',
  'no-apk',
  'help',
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
function parse(argv) {
  const options = {},
    positional = [];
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
    const key = raw.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (booleans.has(raw)) options[key] = inline.length ? !['false', '0', 'no'].includes(inline.join('=')) : true;
    else {
      const value = inline.length ? inline.join('=') : argv[++i];
      if (value === undefined || value.startsWith('--'))
        throw new AppError(codes.INVALID_ARGUMENT, `Для --${raw} нужно значение (пример: --${raw} 16:5 или --${raw}=16:5)`, {
          details: { argument: raw },
        });
      options[key] = value;
    }
  }
  for (const key of ['accept', 'familyFriendly', 'disabled', 'flag']) {
    if (typeof options[key] === 'string')
      options[key] = !['false', '0', 'no', 'off'].includes(options[key].trim().toLowerCase());
  }
  if (options.modifiers !== undefined) options.modifiers = options.modifiers.split(',').filter(Boolean).map(Number);
  return { options, positional };
}
module.exports = { parse };
