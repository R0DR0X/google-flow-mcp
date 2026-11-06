import test from 'node:test';
import assert from 'node:assert/strict';
import { JobQueue } from '../src/queue/job-queue.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a running job blocks a second one', () => {
  const queue = new JobQueue(60000);
  const job = queue.createJob('image_generation');
  queue.startJob(job.id);

  assert.throws(() => queue.createJob('image_generation'), /already in progress/);
});

test('a job that outlives the timeout stops blocking the queue', async () => {
  const queue = new JobQueue(80);
  const hung = queue.createJob('image_generation');
  queue.startJob(hung.id);

  await sleep(150);

  // The whole point: the slot reopens without a manual reset.
  const next = queue.createJob('image_generation');
  assert.equal(next.status, 'queued');
  assert.equal(queue.getJob(hung.id).status, 'failed');
  assert.equal(queue.getJob(hung.id).error.code, 'GENERATION_TIMEOUT');
});

test('the timer reaps a hung job even with nobody calling in', async () => {
  const queue = new JobQueue(80);
  const hung = queue.createJob('image_generation');
  queue.startJob(hung.id);

  await sleep(150);

  assert.equal(queue.getJob(hung.id).status, 'failed');
  assert.equal(queue.currentJob, null);
});

test('a job that finishes in time is never reaped', async () => {
  const queue = new JobQueue(80);
  const job = queue.createJob('image_generation');
  queue.startJob(job.id);
  queue.completeJob(job.id, { status: 'success' });

  await sleep(150);

  assert.equal(queue.getJob(job.id).status, 'completed');
  assert.equal(queue.currentJob, null);
});

test('queue status does not report a stale job as active', async () => {
  const queue = new JobQueue(80);
  const hung = queue.createJob('image_generation');
  queue.startJob(hung.id);

  await sleep(150);

  assert.equal(queue.getStatus().hasActiveJob, false);
});
