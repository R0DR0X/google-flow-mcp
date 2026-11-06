import crypto from 'crypto';
import { logger } from '../utils/logger.js';
import { FlowError, ErrorCodes } from '../utils/errors.js';
import { get } from '../utils/config.js';

const JOB_TIMEOUT = get('jobTimeoutMs', 300000);

/**
 * Simple single-job queue. Only one job can run at a time.
 */
export class JobQueue {
  /**
   * @param {number} timeoutMs - how long a job may stay unfinished before the
   *   queue gives up on it and reopens the slot.
   */
  constructor(timeoutMs = JOB_TIMEOUT) {
    this.timeoutMs = timeoutMs;
    this.currentJob = null;
    this.jobs = new Map();
    this.listeners = new Map();
    this.timer = null;
  }

  /**
   * Fail the active job if it has outlived the timeout.
   *
   * Only completeJob and failJob clear the slot, so a run that dies without
   * reaching either — a hung generation, a browser that goes away mid-click —
   * used to leave `currentJob` in "running" forever, and every later call
   * bounced off JOB_IN_PROGRESS until the server was restarted by hand. This
   * closes that hole: the queue reopens on its own.
   *
   * @returns {object|null} the reaped job, or null if nothing was stale.
   */
  reapStaleJob() {
    const job = this.currentJob;
    if (!job || (job.status !== 'running' && job.status !== 'queued')) return null;

    const startedAt = Date.parse(job.startedAt || job.createdAt);
    if (Number.isNaN(startedAt)) return null;
    // Tolerance: setTimeout may fire a hair early, and without it the timer
    // callback would find the job "not yet stale" and never look again.
    const elapsed = Date.now() - startedAt;
    if (elapsed < this.timeoutMs - 50) return null;

    logger.warn('Job exceeded its timeout — failing it to unblock the queue', {
      jobId: job.id,
      type: job.type,
      elapsedMs: elapsed,
      timeoutMs: this.timeoutMs,
    });
    return this.failJob(
      job.id,
      new FlowError(
        ErrorCodes.GENERATION_TIMEOUT,
        `Job ${job.id} (${job.type}) exceeded the ${this.timeoutMs}ms timeout and was abandoned. ` +
          'The queue is free again; retry the request.',
        { jobId: job.id, timeoutMs: this.timeoutMs }
      )
    );
  }

  clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  generateId() {
    return crypto.randomUUID().slice(0, 8);
  }

  /**
   * Create a new job. Returns job ID.
   * Throws JOB_IN_PROGRESS if another job is already active.
   */
  createJob(type, params = {}) {
    // Backstop for the timer: if it was lost (or the process was asleep), a
    // stale job is still cleared here before it can block this request.
    this.reapStaleJob();

    if (this.currentJob && this.currentJob.status === 'running') {
      throw new FlowError(
        ErrorCodes.JOB_IN_PROGRESS,
        `A job is already in progress: ${this.currentJob.id} (${this.currentJob.type}). Wait for it to complete.`,
        { currentJobId: this.currentJob.id }
      );
    }

    const id = this.generateId();
    const job = {
      id,
      type,
      params,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      result: null,
      error: null,
      progress: 0,
    };

    this.jobs.set(id, job);
    this.currentJob = job;
    logger.info('Job created', { jobId: id, type });

    return job;
  }

  startJob(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job not found: ${id}`);
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    this.clearTimer();
    this.timer = setTimeout(() => this.reapStaleJob(), this.timeoutMs);
    // Never hold the process open just to watch a job.
    this.timer.unref?.();
    this.emit('start', job);
    return job;
  }

  completeJob(id, result) {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job not found: ${id}`);
    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.result = result;
    job.progress = 100;
    this.currentJob = null;
    this.clearTimer();
    this.emit('complete', job);
    logger.info('Job completed', { jobId: id, type: job.type });
    return job;
  }

  failJob(id, error) {
    const job = this.jobs.get(id);
    if (!job) {
      logger.error('Cannot fail unknown job', { jobId: id });
      return null;
    }
    job.status = 'failed';
    job.completedAt = new Date().toISOString();
    job.error = error instanceof Error ? { message: error.message, code: error.code, stack: error.stack } : { message: String(error) };
    this.currentJob = null;
    this.clearTimer();
    this.emit('failed', job);
    logger.error('Job failed', { jobId: id, type: job.type, error: job.error.message });
    return job;
  }

  setManualAction(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.status = 'manual_action_required';
    this.emit('manual', job);
  }

  updateProgress(id, progress) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.progress = Math.min(100, Math.max(0, progress));
  }

  getJob(id) {
    return this.jobs.get(id);
  }

  getCurrentJob() {
    return this.currentJob;
  }

  reset() {
    this.clearTimer();
    this.currentJob = null;
    this.jobs.clear();
    logger.info('Job queue has been forcibly reset.');
  }

  /**
   * @param {number} historyLimit - how many finished jobs to list, newest first.
   */
  getStatus(historyLimit = 5) {
    // So flow_queue_status never reports a zombie as an active job.
    this.reapStaleJob();
    const limit = Number.isFinite(Number(historyLimit)) ? Math.max(0, Math.floor(Number(historyLimit))) : 5;
    const finished = [...this.jobs.values()].filter((job) => job !== this.currentJob);
    const history = finished.reverse().slice(0, limit).map((job) => ({
      id: job.id,
      type: job.type,
      status: job.status,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      error: job.error?.message || null,
    }));
    return {
      hasActiveJob: this.currentJob?.status === 'running' || this.currentJob?.status === 'queued',
      currentJob: this.currentJob ? {
        id: this.currentJob.id,
        type: this.currentJob.type,
        status: this.currentJob.status,
        progress: this.currentJob.progress,
        createdAt: this.currentJob.createdAt,
      } : null,
      totalJobs: this.jobs.size,
      history,
    };
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event).push(callback);
  }

  emit(event, data) {
    const callbacks = this.listeners.get(event) || [];
    callbacks.forEach(cb => {
      try { cb(data); } catch (err) { logger.error('Job queue listener error', { event, error: err.message }); }
    });
  }
}

export const jobQueue = new JobQueue();
export default jobQueue;
