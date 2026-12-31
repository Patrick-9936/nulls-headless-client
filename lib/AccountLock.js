const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { AppError, codes, fromFilesystem } = require('./Errors');
const STALE_CORRUPT_MS = 10000;
class AccountLock {
  constructor(account) {
    this.file = account + '.lock';
    this.id = crypto.randomUUID();
  }
  // Reads the lock holder without throwing: a zero-byte/corrupt file (crash between
  // open('wx') and write) must not permanently brick the account.
  readHolder() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const holder = JSON.parse(raw);
      return { ok: true, holder: holder && typeof holder === 'object' ? holder : null, raw };
    } catch (error) {
      if (error && error.code === 'ENOENT') return { ok: false, gone: true };
      return { ok: false, corrupt: true, error };
    }
  }
  acquire() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
    } catch (error) {
      throw fromFilesystem(error, { file: this.file, operation: 'mkdir' });
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const fd = fs.openSync(this.file, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, id: this.id }));
        } catch (writeError) {
          try {
            fs.closeSync(fd);
          } catch {}
          try {
            fs.unlinkSync(this.file);
          } catch {}
          throw fromFilesystem(writeError, { file: this.file, operation: 'lock' });
        }
        fs.closeSync(fd);
        this.owned = true;
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') throw fromFilesystem(error, { file: this.file, operation: 'lock' });
        const read = this.readHolder();
        if (read.gone) continue;
        let stale = false;
        if (!read.ok) {
          // Unreadable/empty lock: only stale after a grace period, so a concurrent
          // writer inside open()→write() is not robbed.
          try {
            stale = Date.now() - fs.statSync(this.file).mtimeMs > STALE_CORRUPT_MS;
          } catch {
            continue;
          }
          if (!stale)
            throw new AppError(
              codes.ACCOUNT_LOCKED,
              `Файл блокировки ${this.file} пуст или повреждён; если другой процесс не запущен, удалите его вручную`,
              { details: { file: this.file } },
            );
        } else {
          const holder = read.holder;
          if (Number.isInteger(holder && holder.pid) && holder.pid > 0) {
            let alive = true;
            try {
              process.kill(holder.pid, 0);
            } catch (status) {
              if (status.code === 'ESRCH') alive = false;
              else throw status;
            }
            // A live holder includes this same process (second Client on one file):
            // always respect it, never quarantine it as stale.
            if (alive)
              throw new AppError(
                codes.ACCOUNT_LOCKED,
                `Аккаунт уже используется процессом ${holder.pid}. Для онлайн-бота используйте fleet command`,
                { details: { file: this.file, pid: holder.pid } },
              );
          }
          stale = !!(holder && holder.id !== this.id);
        }
        // Quarantine by atomic rename: only one of several waiting processes can move
        // the stale file, the others get ENOENT/EEXIST and re-read the new holder
        // instead of unlinking each other's fresh lock (TOCTOU).
        const quarantine = `${this.file}.stale-${process.pid}-${Date.now()}`;
        try {
          fs.renameSync(this.file, quarantine);
        } catch (renameError) {
          if (renameError.code === 'ENOENT') continue;
          throw fromFilesystem(renameError, { file: this.file, operation: 'lock' });
        }
        try {
          const moved = JSON.parse(fs.readFileSync(quarantine, 'utf8'));
          if (moved && Number.isInteger(moved.pid) && moved.pid > 0 && moved.pid !== process.pid) {
            try {
              process.kill(moved.pid, 0);
              // We moved a live process's lock that appeared between read and rename:
              // put it back if possible and refuse.
              try {
                fs.linkSync(quarantine, this.file);
              } catch {}
              fs.unlinkSync(quarantine);
              throw new AppError(
                codes.ACCOUNT_LOCKED,
                `Аккаунт уже используется процессом ${moved.pid}. Для онлайн-бота используйте fleet command`,
                { details: { file: this.file, pid: moved.pid } },
              );
            } catch (status) {
              if (status instanceof AppError) throw status;
            }
          }
        } catch (inspectError) {
          if (inspectError instanceof AppError) throw inspectError;
        }
        try {
          fs.unlinkSync(quarantine);
        } catch {}
      }
    }
    throw new AppError(codes.ACCOUNT_LOCKED, 'Не удалось занять аккаунт: файл блокировки постоянно меняется. Проверьте другие процессы на этот аккаунт', {
      details: { file: this.file },
    });
  }
  release() {
    const owned = this.owned;
    this.owned = false;
    if (!owned) return;
    const read = this.readHolder();
    if (read.ok && read.holder && read.holder.id === this.id) {
      try {
        fs.unlinkSync(this.file);
      } catch {}
    }
  }
}
module.exports = AccountLock;
