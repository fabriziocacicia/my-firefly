import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { FireflySyncJob, FireflySyncJobStatus } from '../types';
import {
  COMPLETED_BANNER_TTL_MS,
  countUnacknowledgedErrors,
  getCompletedBannerExpiryMs,
  getNextBannerExpiryDelayMs,
  hasDismissibleFinishedJobs,
  isJobBannerVisible,
  isSyncJobActive,
  isSyncJobError,
} from './syncJobVisibility';

const BASE_MS = 1_700_000_000_000;
const STATUSES: FireflySyncJobStatus[] = [
  'queued',
  'running',
  'completed',
  'completed_with_errors',
  'failed',
];

const jobArb = fc
  .record({
    id: fc.integer({ min: 1, max: 1000 }),
    status: fc.constantFrom<FireflySyncJobStatus>(...STATUSES),
    created_offset_ms: fc.integer({ min: -3_600_000, max: 3_600_000 }),
    finished_offset_ms: fc.option(
      fc.integer({ min: -3_600_000, max: 3_600_000 }),
      { nil: null }
    ),
    dismissed: fc.boolean(),
  })
  .map(
    (r, idx): FireflySyncJob => ({
      id: r.id * 100 + idx,
      job_type: 'product_propagate',
      product_id: 1,
      product_name: `Product ${r.id}`,
      status: r.status,
      total_transactions: 1,
      processed_transactions: r.status === 'queued' ? 0 : 1,
      updated_transactions: r.status === 'completed' ? 1 : 0,
      total_splits: 1,
      processed_splits: r.status === 'queued' ? 0 : 1,
      linked_splits: 0,
      updated_splits: r.status === 'completed' ? 1 : 0,
      failed_count: r.status === 'failed' || r.status === 'completed_with_errors' ? 1 : 0,
      failed_transactions: [],
      target_journal_ids: [],
      dismissed_at: r.dismissed ? new Date(BASE_MS).toISOString() : null,
      created_at: new Date(BASE_MS + r.created_offset_ms).toISOString(),
      finished_at:
        r.finished_offset_ms !== null
          ? new Date(BASE_MS + r.finished_offset_ms).toISOString()
          : null,
    })
  );

describe('syncJobVisibility properties', () => {
  test('isJobBannerVisible obeys active, dismissed, error, and TTL monotonicity laws', () => {
    fc.assert(
      fc.property(
        jobArb,
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
        fc.integer({ min: 0, max: 3_600_000 }),
        (job, nowOffsetMs, deltaMs) => {
          const nowMs = BASE_MS + nowOffsetMs;
          const visible = isJobBannerVisible(job, nowMs);

          if (isSyncJobActive(job)) {
            expect(visible).toBe(true);
            return;
          }
          if (job.dismissed_at) {
            expect(visible).toBe(false);
            return;
          }
          if (isSyncJobError(job)) {
            expect(visible).toBe(true);
            return;
          }

          // Completed, non-dismissed: exact TTL check & monotonicity as time advances
          const expiryMs = getCompletedBannerExpiryMs(job);
          const refTs = job.finished_at || job.created_at;
          expect(expiryMs).toBe(Date.parse(refTs) + COMPLETED_BANNER_TTL_MS);
          expect(visible).toBe(expiryMs !== null && nowMs <= expiryMs);

          if (!visible) {
            expect(isJobBannerVisible(job, nowMs + deltaMs)).toBe(false);
          }
        }
      )
    );
  });

  test('getNextBannerExpiryDelayMs, countUnacknowledgedErrors, and hasDismissibleFinishedJobs invariants', () => {
    fc.assert(
      fc.property(
        fc.array(jobArb, { maxLength: 20 }),
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
        (jobs, nowOffsetMs) => {
          const nowMs = BASE_MS + nowOffsetMs;
          const delay = getNextBannerExpiryDelayMs(jobs, nowMs);
          const expiries = jobs
            .map((j) => getCompletedBannerExpiryMs(j))
            .filter((v): v is number => v !== null);

          if (expiries.length === 0) {
            expect(delay).toBeNull();
          } else {
            expect(delay).not.toBeNull();
            expect(delay!).toBeGreaterThanOrEqual(0);
            const earliest = Math.min(...expiries);
            if (earliest >= nowMs) {
              const futureMs = nowMs + delay!;
              const earliestJob = jobs.find(
                (j) => getCompletedBannerExpiryMs(j) === earliest
              )!;
              expect(isJobBannerVisible(earliestJob, futureMs)).toBe(false);
            }
          }

          const errCount = countUnacknowledgedErrors(jobs);
          expect(errCount).toBeGreaterThanOrEqual(0);
          expect(errCount).toBeLessThanOrEqual(jobs.length);
          if (errCount > 0) {
            expect(hasDismissibleFinishedJobs(jobs)).toBe(true);
          }
        }
      )
    );
  });
});
