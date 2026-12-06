import {test, expect} from 'bun:test';
import {
  BACKENDS,
  resolveSelection,
  referenceLines,
  metricRank,
  sceneEntries,
  conditionNotice,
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

test('backend switcher exposes only GPU and CPU', () => {
  expect(BACKENDS).toEqual([['gpu', 'GPU'], ['cpu', 'CPU']]);
});

test('fair 4-mode snapshot switches cleanly between GPU and CPU in both modes', () => {
  const gpuUnpaced = resolveSelection(fairDevice, 'unpaced', 'gpu', 'snapshot');
  expect(gpuUnpaced.mode).toBe('unpaced');
  expect(gpuUnpaced.backend).toBe('gpu');
  expect(sceneEntries(gpuUnpaced.modeData, gpuUnpaced.backend, 'chart').map(([e]) => e))
    .toEqual(['cherenkov', 'skia-metal']);

  const cpuUnpaced = resolveSelection(fairDevice, 'unpaced', 'cpu', 'backend');
  expect(cpuUnpaced.mode).toBe('unpaced');
  expect(cpuUnpaced.backend).toBe('cpu');
  expect(sceneEntries(cpuUnpaced.modeData, cpuUnpaced.backend, 'chart').map(([e]) => e))
    .toEqual(['cherenkov-cpu', 'skia-cpu']);

  const cpuPaced = resolveSelection(fairDevice, 'paced', 'cpu', 'mode');
  expect(cpuPaced.mode).toBe('paced');
  expect(cpuPaced.backend).toBe('cpu');
});

test('legacy snapshot auto-switches mode when selecting GPU or CPU', () => {
  const onLoad = resolveSelection(legacyDevice, 'unpaced', 'gpu', 'snapshot');
  expect(onLoad.mode).toBe('paced');
  expect(onLoad.backend).toBe('gpu');

  const clickCpu = resolveSelection(legacyDevice, 'paced', 'cpu', 'backend');
  expect(clickCpu.mode).toBe('unpaced');
  expect(clickCpu.backend).toBe('cpu');

  const clickPaced = resolveSelection(legacyDevice, 'paced', 'cpu', 'mode');
  expect(clickPaced.mode).toBe('paced');
  expect(clickPaced.backend).toBe('gpu');
});

test('reference lines use 120 Hz for GPU and 60 Hz for CPU', () => {
  const gpuLines = referenceLines({metric: 'latency_p50_ms', mode: 'unpaced', backend: 'gpu'});
  expect(gpuLines).toHaveLength(1);
  expect(gpuLines[0].shortLabel).toBe('120 Hz');
  expect(gpuLines[0].value).toBeCloseTo(1000 / 120, 4);

  const cpuLines = referenceLines({metric: 'latency_p50_ms', mode: 'unpaced', backend: 'cpu'});
  expect(cpuLines).toHaveLength(1);
  expect(cpuLines[0].shortLabel).toBe('60 Hz');
  expect(cpuLines[0].value).toBeCloseTo(1000 / 60, 4);

  const pacedHzGpu = referenceLines({metric: 'achieved_hz', mode: 'paced', backend: 'gpu'});
  expect(pacedHzGpu.map(l => l.value)).toEqual([120]);
  const pacedHzCpu = referenceLines({metric: 'achieved_hz', mode: 'paced', backend: 'cpu'});
  expect(pacedHzCpu.map(l => l.value)).toEqual([60]);
  expect(referenceLines({metric: 'achieved_hz', mode: 'unpaced', backend: 'cpu'})).toEqual([]);
});

test('metricRank respects 60 Hz CPU cap, 120 Hz GPU cap, and unpaced ordering', () => {
  const cpuHit = {frame_p50_ms: 16.67, requested_hz: 60, _backend: 'cpu'};
  const cpuMiss = {frame_p50_ms: 25.0, requested_hz: 60, _backend: 'cpu'};

  expect(metricRank(cpuHit, 'frame_p50_ms', 'paced')[0]).toBe(0);
  expect(metricRank(cpuMiss, 'frame_p50_ms', 'paced')[0]).toBe(1);
  expect(metricRank({achieved_hz: 240}, 'achieved_hz', 'unpaced')[1])
    .toBeLessThan(metricRank({achieved_hz: 60}, 'achieved_hz', 'unpaced')[1]);
});

test('conditionNotice reports actual measured resolution and pacing', () => {
  const note = conditionNotice({
    mode: 'paced',
    backend: 'cpu',
    modeData: fairDevice.modes.paced,
    scene: 'chart',
    deviceKey: 'ipad-pro-m4',
    entries: sceneEntries(fairDevice.modes.paced, 'cpu', 'chart'),
    metric: 'latency_p50_ms',
    fallbackResolution: 'native',
  });
  expect(note).toContain('2752×2064');
  expect(note).toContain('60 Hz');
});
