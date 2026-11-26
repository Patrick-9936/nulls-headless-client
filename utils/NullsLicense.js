const fs = require('fs');
const path = require('path');
const { AppError, codes, fromFilesystem } = require('../lib/Errors');

function apply(config, root) {
  const file = path.resolve(root, config.clientLicensePath || 'client-license.bin');
  let license;
  try {
    license = fs.readFileSync(file);
  } catch (error) {
    throw fromFilesystem(error, { file });
  }
  // Неверный блок — LICENSE_INVALID. В details только размеры, не содержимое.
  if (license.length < 58) {
    throw new AppError(codes.LICENSE_INVALID, 'Invalid installed Nulls APK license block', {
      details: { file, expected: 58, actual: license.length, reason: 'too-short' },
    });
  }
  const declared = license.readUInt16LE(56);
  if (declared > license.length - 58) {
    throw new AppError(codes.LICENSE_INVALID, 'Invalid installed Nulls APK license block', {
      details: { file, expected: license.length - 58, actual: declared, reason: 'tail-out-of-range' },
    });
  }
  if (!Number.isSafeInteger(config.apkSize) || config.apkSize <= 0) {
    throw new AppError(codes.INVALID_CONFIG, 'Nulls APK size is required', {
      details: { field: 'apkSize', file },
    });
  }
  config.loginClientSeed = (config.apkSize ^ 4330295) | 0;
  // memoryClass 'random' picks per call so a bot fleet doesn't all report the
  // same memory tier (less fingerprintable); a fixed value is used verbatim.
  const resolveMemory = () =>
    config.memoryClass === 'random'
      ? Math.random() < 0.5
        ? 'high_memory'
        : 'low_memory'
      : config.memoryClass || 'low_memory';
  config.createHelloExtra = () =>
    Buffer.concat([
      license,
      Buffer.from(
        JSON.stringify({
          features: [resolveMemory()],
          timestamp: Date.now(),
          connection: 'Keep-Alive',
          modificationIds: config.loginModificationIds || [],
        }) + '\0',
      ),
    ]);
  return config;
}

module.exports = { apply };
