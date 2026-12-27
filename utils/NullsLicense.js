const fs = require('fs');
const os = require('os');
const path = require('path');
const { AppError, codes, fromFilesystem } = require('../lib/Errors');

// Device class for the ClientHello extra: >= 4 GiB RAM is high_memory, everything
// else (including devices where os.totalmem() is unavailable) is low_memory.
function detectMemoryClass() {
  try {
    return os.totalmem() >= 4 * 1024 ** 3 ? 'high_memory' : 'low_memory';
  } catch {
    return 'low_memory';
  }
}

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
  const memoryClass =
    config.memoryClass === 'low_memory' || config.memoryClass === 'high_memory'
      ? config.memoryClass
      : detectMemoryClass();
  config.memoryClass = memoryClass;
  config.createHelloExtra = () => {
    // Wildcat fn524: "challenge" is always features[0], followed by the memory class.
    // modificationIds is always present in the JSON (empty array by default).
    const hello = {
      features: ['challenge', memoryClass],
      timestamp: Date.now(),
      connection: config.helloConnection || 'Keep-Alive',
      modificationIds: Array.isArray(config.helloModificationIds) ? config.helloModificationIds : [],
    };
    return Buffer.concat([license, Buffer.from(JSON.stringify(hello) + '\0')]);
  };
  return config;
}

module.exports = { apply };
