import {test, expect} from 'bun:test';
import {
  resolveSelection,
  referenceLines,
  metricRank,
  sceneEntries,
  conditionNotice,
  sameResolution,
} from '../docs/snapshot.mjs';

const makeScene = (engines, width, height, requested_hz, overrides = {}) => ({
  chart: Object.fromEntries(engines.map(eng => [eng, {
    width,
    height,
    requested_hz,
    latency_p50_ms: 2.0,
    frame_p50_ms: requested_hz ? 1000 / requested_hz : 2.0,
    achieved_hz: requested_hz ?? 500.0,
    ...overrides[eng],
  }])),
});

const fairDevice = {
  modes: {
    unpaced: {
      gpu: makeScene(['cherenkov', 'skia-metal'], 2752, 2064, null),
      cpu: makeScene(['cherenkov-cpu', 'skia-cpu'], 2752, 2064, null),
    },
    paced: {
      gpu: makeScene(['cherenkov', 'skia-metal'], 2752, 2064, 120),
      cpu: makeScene(['cherenkov-cpu', 'skia-cpu'], 2752, 2064, 60),
    },
  },
};

const legacyDevice = {
  modes: {
    paced: {gpu: makeScene(['cherenkov', 'skia-metal'], 2752, 2064, 120)},
    unpaced: {cpu: makeScene(['cherenkov-cpu', 'skia-cpu'], 1024, 2216, null)},
  },
};

test('fair 4-mode snapshot defaults to unpaced GPU + CPU direct comparison', () => {
  const sel = resolveSelection(fairDevice, 'unpaced', 'all', 'snapshot');
  expect(sel.mode).toBe('unpaced');
  expect(sel.backend).toBe('all');
  expect(sel.canCompareAll).toBe(true);
  expect(sel.canCompareAny).toBe(true);
  const entries = sceneEntries(sel.modeData, sel.backend, 'chart');
  expect(entries.map(([e]) => e)).toEqual(['cherenkov', 'skia-metal', 'cherenkov-cpu', 'skia-cpu']);
});

test('legacy snapshot disables GPU + CPU and auto-switches modes cleanly', () => {
  const onLoad = resolveSelection(legacyDevice, 'unpaced', 'all', 'snapshot');
  expect(onLoad.canCompareAny).toBe(false);
  expect(onLoad.mode).toBe('paced');
  expect(onLoad.backend).toBe('gpu');

  const clickCpu = resolveSelection(legacyDevice, 'paced', 'cpu', 'backend');
  expect(clickCpu.mode).toBe('unpaced');
  expect(clickCpu.backend).toBe('cpu');

  const clickPaced = resolveSelection(legacyDevice, 'paced', 'cpu', 'mode');
  expect(clickPaced.mode).toBe('paced');
  expect(clickPaced.backend).toBe('gpu');
});

test('direct GPU + CPU comparison is rejected when resolutions differ', () => {
  const mismatched = {
    modes: {
      unpaced: {
        gpu: makeScene(['cherenkov'], 2752, 2064, null),
        cpu: makeScene(['cherenkov-cpu'], 1024, 2216, null),
      },
    },
  };
  expect(sameResolution(mismatched.modes.unpaced.gpu, mismatched.modes.unpaced.cpu)).toBe(false);
  const sel = resolveSelection(mismatched, 'unpaced', 'all', 'snapshot');
  expect(sel.canCompareAll).toBe(false);
  expect(sel.backend).toBe('gpu');
});

test('reference lines use 60 Hz for CPU, 120 Hz for GPU, and both for GPU + CPU', () => {
  const gpuLines = referenceLines({metric: 'latency_p50_ms', mode: 'unpaced', backend: 'gpu'});
  expect(gpuLines).toHaveLength(1);
  expect(gpuLines[0].shortLabel).toBe('120 Hz');
  expect(gpuLines[0].value).toBeCloseTo(1000 / 120, 4);

  const cpuLines = referenceLines({metric: 'latency_p50_ms', mode: 'unpaced', backend: 'cpu'});
  expect(cpuLines).toHaveLength(1);
  expect(cpuLines[0].shortLabel).toBe('60 Hz');
  expect(cpuLines[0].value).toBeCloseTo(1000 / 60, 4);

  const allLines = referenceLines({metric: 'latency_p50_ms', mode: 'unpaced', backend: 'all'});
  expect(allLines.map(l => l.shortLabel)).toEqual(['GPU 120 Hz', 'CPU 60 Hz']);

  const pacedHzAll = referenceLines({metric: 'achieved_hz', mode: 'paced', backend: 'all'});
  expect(pacedHzAll.map(l => l.value)).toEqual([60, 120]);
  expect(referenceLines({metric: 'achieved_hz', mode: 'unpaced', backend: 'all'})).toEqual([]);
});

test('metricRank respects 60 Hz CPU cap, 120 Hz GPU cap, and unpaced ordering', () => {
  const gpuHit = {frame_p50_ms: 8.34, requested_hz: 120, _backend: 'gpu'};
  const cpuHit = {frame_p50_ms: 16.67, requested_hz: 60, _backend: 'cpu'};
  const cpuMiss = {frame_p50_ms: 25.0, requested_hz: 60, _backend: 'cpu'};

  const rGpu = metricRank(gpuHit, 'frame_p50_ms', 'paced', 'all');
  const rCpu = metricRank(cpuHit, 'frame_p50_ms', 'paced', 'all');
  const rMiss = metricRank(cpuMiss, 'frame_p50_ms', 'paced', 'all');
  expect(rGpu[0]).toBe(0);
  expect(rCpu[0]).toBe(0);
  expect(rMiss[0]).toBe(1);
  expect(rGpu[1]).toBeLessThan(rCpu[1]);

  // Achieved Hz sorts higher first
  expect(metricRank({achieved_hz: 240}, 'achieved_hz', 'unpaced', 'all')[1])
    .toBeLessThan(metricRank({achieved_hz: 60}, 'achieved_hz', 'unpaced', 'all')[1]);
});

test('conditionNotice reports actual measured resolution and mode', () => {
  const note = conditionNotice({
    mode: 'paced',
    backend: 'all',
    modeData: fairDevice.modes.paced,
    scene: 'chart',
    deviceKey: 'ipad-pro-m4',
    entries: sceneEntries(fairDevice.modes.paced, 'all', 'chart'),
    metric: 'latency_p50_ms',
    fallbackResolution: 'native',
  });
  expect(note).toContain('2752×2064');
  expect(note).toContain('120 Hz');
  expect(note).toContain('60 Hz');
});
