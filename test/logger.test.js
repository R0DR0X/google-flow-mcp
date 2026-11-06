import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawnSync } from 'child_process';
import { logger, resolveLogDir, DEFAULT_LOG_DIR } from '../src/utils/logger.js';

const REPO = path.resolve(import.meta.dirname, '..');
const LOGGER = path.join(REPO, 'src', 'utils', 'logger.js');
const realLogFile = () => path.join(REPO, 'logs', `flow-${new Date().toISOString().slice(0, 10)}.log`);
const realLogHas = (marker) => fs.existsSync(realLogFile()) && fs.readFileSync(realLogFile(), 'utf-8').includes(marker);
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test('production runs log to the repository logs/ directory', () => {
  assert.equal(DEFAULT_LOG_DIR, path.join(REPO, 'logs'));
  assert.equal(resolveLogDir({}), DEFAULT_LOG_DIR);
});

test('under node --test no log file is written, unless FLOW_LOG_DIR says where', () => {
  assert.equal(resolveLogDir({ NODE_TEST_CONTEXT: 'child-v8' }), null);
  assert.equal(resolveLogDir({ NODE_TEST_CONTEXT: 'child', FLOW_LOG_DIR: '/tmp/flow-logs' }), '/tmp/flow-logs');
  assert.equal(resolveLogDir({ FLOW_LOG_DIR: 'relative/logs' }), path.resolve('relative/logs'));
});

test('a line logged by a unit test never reaches the real log file', async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, 'this file runs under node --test');
  const marker = `unit-test-marker-${crypto.randomUUID()}`;
  logger.info(marker);
  logger.warn(marker);
  logger.error(marker);
  logger.debug(marker);
  await settle();
  assert.equal(realLogHas(marker), false);
});

test('FLOW_LOG_DIR sends the log file to that directory instead of logs/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-log-'));
  try {
    const marker = `flow-log-dir-marker-${crypto.randomUUID()}`;
    const env = { ...process.env, FLOW_LOG_DIR: dir };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [
      '--input-type=module', '-e',
      `const { logger } = await import(${JSON.stringify(LOGGER)}); logger.info(${JSON.stringify(marker)});`,
    ], { env, encoding: 'utf-8' });
    assert.equal(run.status, 0, run.stderr);
    const files = fs.readdirSync(dir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^flow-\d{4}-\d{2}-\d{2}\.log$/);
    assert.match(fs.readFileSync(path.join(dir, files[0]), 'utf-8'), new RegExp(`INFO  ${marker}`));
    assert.equal(realLogHas(marker), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
