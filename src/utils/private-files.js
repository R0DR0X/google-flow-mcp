import fs from 'fs';

/**
 * Logs, screenshots, results and the project list hold prompts and the
 * account's email. A mode given at creation does not change what an earlier
 * version left group-readable, so the mode is also set on what exists.
 */
function restrict(target, mode) {
  try {
    fs.chmodSync(target, mode);
  } catch { /* not ours, or a file system without modes */ }
}

export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  restrict(dir, 0o700);
}

export function writePrivateFile(file, data) {
  if (fs.existsSync(file)) restrict(file, 0o600);
  fs.writeFileSync(file, data, { mode: 0o600 });
}
