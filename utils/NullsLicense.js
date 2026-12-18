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
  config.createHelloExtra = () =>
    Buffer.concat([
      license,
      Buffer.from(
        JSON.stringify({
          features: config.helloFeatures || [memoryClass],
          timestamp: Date.now(),
          connection: config.helloConnection || 'Keep-Alive',
          // The shipped mod serialises a Java Object[] here, which lands on the wire as
          // "[Ljava.lang.Object;@xxxxxx". Configurable via helloModificationIds when needed.
          modificationIds:
            config.helloModificationIds !== undefined ? config.helloModificationIds : [],
        }) + '\0',
      ),
    ]);
  return config;
}

module.exports = { apply };
