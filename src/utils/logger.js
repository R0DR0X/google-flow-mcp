import fs from 'fs';
import path from 'path';
import { ensurePrivateDir } from './private-files.js';

let logStream;
export const DEFAULT_LOG_DIR = path.resolve(import.meta.dirname, '../../logs');

/**
 * Where the log file goes: FLOW_LOG_DIR when set, nowhere under `node --test`
 * (which sets NODE_TEST_CONTEXT in every test process), else logs/. Unit
 * tests drive fake pages, and their "Clicking Generate" lines in the real log
 * read like real spending.
 * @returns {string|null} the directory, or null for no log file
 */
export function resolveLogDir(env = process.env) {
  if (env.FLOW_LOG_DIR) return path.resolve(env.FLOW_LOG_DIR);
  if (env.NODE_TEST_CONTEXT) return null;
  return DEFAULT_LOG_DIR;
}

function getLogStream() {
  if (logStream === undefined) {
    const dir = resolveLogDir();
    if (dir) {
      // Lines hold prompts and the account's email: owner-only.
      // A directory the user chose keeps the mode the user gave it.
      if (dir === DEFAULT_LOG_DIR) ensurePrivateDir(dir);
      else fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const logFile = path.join(dir, `flow-${new Date().toISOString().slice(0, 10)}.log`);
      logStream = fs.createWriteStream(logFile, { flags: 'a', mode: 0o600 });
    } else {
      logStream = null;
    }
  }
  return logStream;
}

function writeLine(line) {
  const stream = getLogStream();
  if (stream) stream.write(line + '\n');
}

function timestamp() {
  return new Date().toISOString();
}

export const logger = {
  info(msg, data = {}) {
    const line = `[${timestamp()}] INFO  ${msg} ${Object.keys(data).length ? JSON.stringify(data) : ''}`;
    // stderr, never stdout: stdout carries the MCP JSON-RPC stream, and any
    // stray text on it makes the client fail to parse the protocol.
    console.error(line);
    writeLine(line);
  },

  warn(msg, data = {}) {
    const line = `[${timestamp()}] WARN  ${msg} ${Object.keys(data).length ? JSON.stringify(data) : ''}`;
    console.warn(line);
    writeLine(line);
  },

  error(msg, data = {}) {
    const line = `[${timestamp()}] ERROR ${msg} ${Object.keys(data).length ? JSON.stringify(data) : ''}`;
    console.error(line);
    writeLine(line);
  },

  debug(msg, data = {}) {
    const line = `[${timestamp()}] DEBUG ${msg} ${Object.keys(data).length ? JSON.stringify(data) : ''}`;
    if (process.env.DEBUG) {
      console.debug(line);
    }
    writeLine(line);
  }
};
