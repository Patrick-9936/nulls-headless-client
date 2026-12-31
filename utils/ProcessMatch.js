const fs = require('node:fs');
const path = require('node:path');
// Checks that /proc/<pid>/cmdline runs exactly this script. Node is often started
// with a relative path (`node tools/fleet.js run`), so compare the resolved argv
// script against __filename instead of searching for the absolute path string.
function scriptMatches(pid, filename) {
  try {
    const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    let cwd = null;
    try {
      cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
    } catch {}
    for (const arg of argv.slice(1)) {
      if (!/\.js$/i.test(arg)) continue;
      const resolved = cwd ? path.resolve(cwd, arg) : path.resolve(arg);
      if (resolved === filename) return true;
    }
    return argv.some((arg) => arg === filename || arg.includes(path.basename(filename)));
  } catch {
    return false;
  }
}
module.exports = { scriptMatches };
