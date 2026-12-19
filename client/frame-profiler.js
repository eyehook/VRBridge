import { object } from './operations.js';

const windowMs = 15_000;
const capacity = 4096;
const number = { type: 'number', minimum: 0 };
const count = { type: 'integer', minimum: 0 };
const nullable = schema => ({ oneOf: [schema, { type: 'null' }] });
const summary = object({ median: number, p95: number, worst: number }, ['median', 'p95', 'worst']);
const fields = {
  status: { enum: ['collecting', 'paused'] },
  source: { enum: ['desktop', 'xr', null] },
  windowMs: number,
  frameCount: count,
  intervalCount: count,
  refreshRateHz: nullable(number),
  frameIntervalMs: nullable(summary),
  cpuFrameMs: nullable(summary),
  estimatedMissedFrames: nullable(count),
  drawCalls: nullable(count),
  triangles: nullable(count),
  instances: nullable(count),
  shadowDrawCalls: count,
  shadowUpdatesHz: number,
  shadowCpuMs: nullable(summary),
};

export const profileOperation = {
  name: 'diagnostics.profile',
  description: 'Read the active viewer’s rolling 15 seconds of scene rendering. Samples are frozen while Admin Settings is open.',
  parameters: object(),
  response: object(fields, Object.keys(fields)),
};

function summarize(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const middle = values.length >> 1;
  return {
    median: values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
    p95: values[Math.ceil(values.length * 0.95) - 1],
    worst: values.at(-1),
  };
}

export function createFrameProfiler() {
  const shadowTimes = new Float64Array(capacity);
  const shadowUpdates = new Uint8Array(capacity);
  const shadowCalls = new Uint32Array(capacity);
  const times = new Float64Array(capacity);
  const intervals = new Float64Array(capacity);
  const cpuTimes = new Float64Array(capacity);
  let start = 0;
  let length = 0;
  let sceneTime = 0;
  let previous;
  let session;
  let refreshRateHz = null;
  let paused = false;
  let drawCalls = null;
  let triangles = null;
  let instances = null;

  function reset() {
    start = length = sceneTime = 0;
    previous = undefined;
    drawCalls = triangles = instances = null;
  }

  return {
    reset,
    setPaused(value) {
      if (paused !== value) previous = undefined;
      paused = value;
    },
    record(time, cpuMs, xrSession, render, instanceCount, shadows) {
      if (paused) return;
      const rate = xrSession?.frameRate;
      const hz = Number.isFinite(rate) && rate > 0 ? rate : null;
      if (session !== xrSession || refreshRateHz !== hz) reset();
      session = xrSession;
      refreshRateHz = hz;

      const interval = previous !== undefined && time > previous ? time - previous : 0;
      previous = time;
      sceneTime += interval;
      while (length && (sceneTime - times[start] >= windowMs || length === capacity)) {
        start = (start + 1) % capacity;
        length--;
      }
      const slot = (start + length++) % capacity;
      shadowTimes[slot] = shadows?.cpuMs ?? 0;
      shadowUpdates[slot] = shadows?.updates ?? 0;
      shadowCalls[slot] = shadows?.calls ?? 0;
      times[slot] = sceneTime;
      intervals[slot] = interval;
      cpuTimes[slot] = cpuMs;
      drawCalls = render.calls;
      triangles = render.triangles;
      instances = instanceCount;
    },
    snapshot() {
      const frameIntervals = [];
      const cpu = [], shadowCpu = [];
      let updates = 0, calls = 0, elapsed = 0;
      let missed = 0;
      for (let i = 0; i < length; i++) {
        const slot = (start + i) % capacity;
        const interval = intervals[slot];
        if (interval > 0) {
          frameIntervals.push(interval);
          if (refreshRateHz) missed += Math.max(0, Math.round(interval * refreshRateHz / 1000) - 1);
        }
        cpu.push(cpuTimes[slot]);
        elapsed += interval;
        updates += shadowUpdates[slot];
        calls += shadowCalls[slot];
        if (shadowUpdates[slot]) shadowCpu.push(shadowTimes[slot]);
      }
      return {
        status: paused ? 'paused' : 'collecting',
        source: session === undefined ? null : session ? 'xr' : 'desktop',
        windowMs, frameCount: length, intervalCount: frameIntervals.length, refreshRateHz,
        frameIntervalMs: summarize(frameIntervals), cpuFrameMs: summarize(cpu),
        estimatedMissedFrames: refreshRateHz && frameIntervals.length ? missed : null,
        drawCalls, triangles, instances,
        shadowDrawCalls: calls, shadowUpdatesHz: elapsed ? updates * 1000 / elapsed : 0,
        shadowCpuMs: summarize(shadowCpu),
      };
    },
  };
}
