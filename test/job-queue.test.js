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

test('queue status returns recent job history, newest first, honoring history_limit', () => {
  const queue = new JobQueue(60000);
  for (const type of ['image_generation', 'video_generation', 'create_character']) {
    const job = queue.createJob(type);
    queue.startJob(job.id);
    if (type === 'video_generation') queue.failJob(job.id, new Error('limit reached'));
    else queue.completeJob(job.id, { status: 'success' });
  }

  const two = queue.getStatus(2);
  assert.deepEqual(two.history.map((j) => j.type), ['create_character', 'video_generation']);
  assert.equal(two.history[1].status, 'failed');
  assert.equal(two.history[1].error, 'limit reached');
  assert.equal(two.history[0].status, 'completed');
  assert.ok(two.history[0].completedAt);
  assert.equal(two.totalJobs, 3);

  assert.equal(queue.getStatus().history.length, 3, 'default limit is 5');
  assert.equal(queue.getStatus(0).history.length, 0);
});
