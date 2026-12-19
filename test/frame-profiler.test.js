import assert from 'node:assert/strict';
import test from 'node:test';
import { createFrameProfiler, profileOperation } from '../client/frame-profiler.js';
import { invalid } from '../client/operations.js';

test('frame profiling excludes settings time and restarts cleanly after reset', () => {
  const profiler = createFrameProfiler();
  const session = { frameRate: 100 };
  const render = { calls: 4, triangles: 80 };
  profiler.record(100, 2, session, render, 12);
  profiler.record(110, 4, session, render, 12);
  profiler.record(130, 6, session, render, 12);
  const sample = {
    status: 'collecting', source: 'xr', windowMs: 15_000, frameCount: 3, intervalCount: 2,
    refreshRateHz: 100, frameIntervalMs: { median: 15, p95: 20, worst: 20 },
    cpuFrameMs: { median: 4, p95: 6, worst: 6 }, estimatedMissedFrames: 1,
    shadowDrawCalls: 0, shadowUpdatesHz: 0, shadowCpuMs: null,
    drawCalls: 4, triangles: 80, instances: 12,
  };
  assert.deepEqual(profiler.snapshot(), sample);
  assert.equal(invalid(sample, profileOperation.response), null);

  profiler.setPaused(true);
  profiler.record(20_000, 99, session, { calls: 1, triangles: 1 }, 0);
  assert.deepEqual(profiler.snapshot(), { ...sample, status: 'paused' });
  profiler.setPaused(false);
  profiler.record(20_010, 2, session, render, 12);
  assert.equal(profiler.snapshot().frameCount, 4);
  assert.deepEqual(profiler.snapshot().frameIntervalMs, sample.frameIntervalMs);

  profiler.setPaused(true);
  profiler.reset();
  profiler.record(30_000, 99, session, render, 12);
  const reset = profiler.snapshot();
  assert.equal(reset.status, 'paused');
  for (const key of ['frameCount', 'intervalCount']) assert.equal(reset[key], 0);
  for (const key of ['frameIntervalMs', 'cpuFrameMs', 'estimatedMissedFrames', 'drawCalls', 'triangles', 'instances']) {
    assert.equal(reset[key], null);
  }
  assert.equal(invalid(reset, profileOperation.response), null);
  profiler.setPaused(false);
  profiler.record(30_010, 1, session, render, 12);
  assert.equal(profiler.snapshot().intervalCount, 0);
  profiler.record(30_020, 1, session, render, 12);
  assert.deepEqual(profiler.snapshot().frameIntervalMs, { median: 10, p95: 10, worst: 10 });
});

test('frame profiling keeps only 15 seconds of sampled scene time and isolates display modes', () => {
  const profiler = createFrameProfiler();
  const render = { calls: 4, triangles: 80 };
  for (let second = 0; second <= 20; second++) {
    profiler.record(second * 1000, second, null, render, 12);
  }
  const sample = profiler.snapshot();
  assert.equal(sample.source, 'desktop');
  assert.equal(sample.refreshRateHz, null);
  assert.equal(sample.estimatedMissedFrames, null);
  assert.equal(sample.frameCount, 15);
  assert.deepEqual(sample.cpuFrameMs, { median: 13, p95: 20, worst: 20 });

  const session = { frameRate: 72 };
  profiler.record(21_000, 2, session, render, 12);
  assert.equal(profiler.snapshot().source, 'xr');
  assert.equal(profiler.snapshot().frameCount, 1);
  assert.equal(profiler.snapshot().intervalCount, 0);
  session.frameRate = 90;
  profiler.record(21_020, 2, session, render, 12);
  assert.equal(profiler.snapshot().refreshRateHz, 90);
  assert.equal(profiler.snapshot().frameCount, 1);
});
