import {finite} from './history.mjs';

export const GPU_TARGET_HZ = 120;
export const CPU_TARGET_HZ = 60;

export const MODES = [
  ['unpaced', 'Unpaced'],
  ['paced', 'Paced'],
];

export const BACKENDS = [
  ['gpu', 'GPU'],
  ['cpu', 'CPU'],
];

export function deviceModes(deviceData) {
  if (!deviceData) return {};
  if (deviceData.modes) return deviceData.modes;
  const modes = {};
  if (deviceData.gpu) modes.paced = {gpu: deviceData.gpu};
  if (deviceData.cpu) modes.unpaced = {cpu: deviceData.cpu};
  return modes;
}

export function resolutionOf(backendMap) {
  if (!backendMap) return null;
  for (const engines of Object.values(backendMap)) {
    for (const row of Object.values(engines ?? {})) {
      if (finite(row?.width) && finite(row?.height)) {
        return {width: row.width, height: row.height};
      }
    }
  }
  return null;
}

export function requestedHzOf(backendMap) {
  if (!backendMap) return null;
  for (const engines of Object.values(backendMap)) {
    for (const row of Object.values(engines ?? {})) {
      if (finite(row?.requested_hz)) return row.requested_hz;
    }
  }
  return null;
}

export function resolveSelection(deviceData, preferredMode, preferredBackend, priority = 'mode') {
  const modes = deviceModes(deviceData);
  const availableModes = MODES.map(([id]) => id).filter(id => Boolean(modes[id]?.gpu || modes[id]?.cpu));
  const hasGpuAny = availableModes.some(id => Boolean(modes[id]?.gpu));
  const hasCpuAny = availableModes.some(id => Boolean(modes[id]?.cpu));

  let mode = availableModes.includes(preferredMode) ? preferredMode : (availableModes[0] ?? 'unpaced');
  let backend = preferredBackend === 'cpu' ? 'cpu' : 'gpu';

  if (priority === 'snapshot' || priority === 'backend') {
    if (backend === 'gpu' && !modes[mode]?.gpu) {
      const alt = availableModes.find(id => Boolean(modes[id]?.gpu));
      if (alt) mode = alt;
      else backend = 'cpu';
    } else if (backend === 'cpu' && !modes[mode]?.cpu) {
      const alt = availableModes.find(id => Boolean(modes[id]?.cpu));
      if (alt) mode = alt;
      else backend = 'gpu';
    }
  } else {
    if (backend === 'gpu' && !modes[mode]?.gpu) {
      backend = modes[mode]?.cpu ? 'cpu' : 'gpu';
    } else if (backend === 'cpu' && !modes[mode]?.cpu) {
      backend = modes[mode]?.gpu ? 'gpu' : 'cpu';
    }
  }

  const modeData = modes[mode] ?? {};
  return {
    mode,
    backend,
    modes,
    modeData,
    availableModes,
    hasGpuInMode: Boolean(modeData.gpu),
    hasCpuInMode: Boolean(modeData.cpu),
    hasGpuAny,
    hasCpuAny,
  };
}

export function scenesForSelection(modeData, backend) {
  if (!modeData) return [];
  return Object.keys(modeData[backend] ?? {});
}

export function sceneEntries(modeData, backend, scene) {
  if (!modeData) return [];
  return Object.entries(modeData[backend]?.[scene] ?? {}).map(([engine, row]) => [engine, {...row, _backend: backend}]);
}

export function targetHzForRow(row) {
  if (finite(row?.requested_hz)) return row.requested_hz;
  return row?._backend === 'cpu' ? CPU_TARGET_HZ : GPU_TARGET_HZ;
}

export function metricRank(row, metric, mode) {
  const value = row?.[metric];
  if (!finite(value)) return [2, Infinity];
  if (metric === 'achieved_hz') return [0, -value];
  if (mode === 'paced' && (metric === 'frame_p50_ms' || metric === 'frame_p99_ms')) {
    const targetMs = 1000 / targetHzForRow(row);
    const missed = value > targetMs + 0.1 ? 1 : 0;
    return [missed, Math.abs(value - targetMs)];
  }
  return [0, value];
}

export function referenceLines({metric, mode, backend}) {
  if (metric.endsWith('_ms')) {
    if (backend === 'cpu') {
      return [{value: 1000 / CPU_TARGET_HZ, label: '60 Hz budget (16.67 ms)', shortLabel: '60 Hz', color: '#888'}];
    }
    return [{value: 1000 / GPU_TARGET_HZ, label: '120 Hz budget (8.33 ms)', shortLabel: '120 Hz', color: '#888'}];
  }
  if (metric === 'achieved_hz' && mode === 'paced') {
    if (backend === 'cpu') {
      return [{value: CPU_TARGET_HZ, label: '60 Hz cap', shortLabel: '60 Hz', color: '#888'}];
    }
    return [{value: GPU_TARGET_HZ, label: '120 Hz cap', shortLabel: '120 Hz', color: '#888'}];
  }
  return [];
}

export function metricDescription(metric, mode, backend) {
  const isPaced = mode === 'paced';
  if (metric === 'latency_p50_ms') {
    return 'End-to-end submit-to-completion time per frame. Lower is better.';
  }
  if (metric === 'latency_p99_ms') {
    return '99th-percentile submit-to-completion time per frame. Lower is better.';
  }
  if (metric === 'frame_p50_ms') {
    if (!isPaced) return 'Wall-clock interval between consecutive completed frames (unpaced full load). Lower is better.';
    if (backend === 'cpu') return 'Wall-clock interval between consecutive completed frames under 60 Hz pacing. Closer to 16.67 ms is steadier; above 16.67 ms means dropped frames.';
    return 'Wall-clock interval between consecutive completed frames under 120 Hz pacing. Closer to 8.33 ms is steadier; above 8.33 ms means dropped frames; below 8.33 ms is pacing jitter, not faster rendering.';
  }
  if (metric === 'frame_p99_ms') {
    if (!isPaced) return '99th-percentile interval between consecutive completed frames (unpaced full load). Lower is better.';
    if (backend === 'cpu') return '99th-percentile interval between consecutive completed frames under 60 Hz pacing. Spikes above 16.67 ms indicate missed deadlines.';
    return '99th-percentile interval between consecutive completed frames under 120 Hz pacing. Closer to 8.33 ms is steadier; spikes above 8.33 ms indicate missed deadlines.';
  }
  if (metric === 'gpu_p50_ms') {
    return 'On-GPU execution time from timestamp queries. Lower is better (CPU rasterizers do not submit GPU work).';
  }
  if (metric === 'cpu_p50_ms') {
    if (backend === 'gpu') return 'CPU-side frame work (lowering, encoding, and submission). Lower is better.';
    return `Full CPU software rasterization time per frame (${isPaced ? '60 Hz paced' : 'unpaced full load'}). Lower is better.`;
  }
  if (metric === 'achieved_hz') {
    if (!isPaced) return 'Sustained completed frame rate under unpaced full load. Higher is better.';
    if (backend === 'cpu') return 'Sustained completed frame rate under 60 Hz pacing. Higher is better (capped at 60 Hz).';
    return 'Sustained completed frame rate under 120 Hz pacing. Higher is better (capped at 120 Hz).';
  }
  if (metric === 'energy_mj') return 'Energy consumed per rendered frame. Lower is better.';
  if (metric === 'process_mem_mib') return 'Steady-state process memory footprint (phys_footprint on Apple, PSS on Android). Lower is better.';
  if (metric === 'driver_gpu_mem_mib') return 'Steady-state driver-reported GPU memory allocation. Lower is better.';
  return 'Lower is better.';
}

function formatResolution(res, fallback = 'native') {
  return res ? `${res.width}×${res.height}` : fallback;
}

export function conditionNotice({mode, backend, modeData, scene, deviceKey, entries, metric, fallbackResolution}) {
  const isPaced = mode === 'paced';
  const gpuRes = resolutionOf(modeData?.gpu);
  const cpuRes = resolutionOf(modeData?.cpu);
  const gpuHz = requestedHzOf(modeData?.gpu) ?? GPU_TARGET_HZ;
  const cpuHz = requestedHzOf(modeData?.cpu) ?? CPU_TARGET_HZ;

  let head;
  if (backend === 'gpu') {
    const resText = formatResolution(gpuRes, fallbackResolution);
    head = isPaced
      ? `GPU measured at ${resText} with ${gpuHz} Hz pacing (DVFS may downclock idle frames). `
      : `GPU measured unpaced (full load) at ${resText}. `;
  } else {
    const resText = formatResolution(cpuRes, fallbackResolution);
    head = isPaced
      ? `CPU measured at ${resText} with ${cpuHz} Hz pacing. `
      : `CPU measured unpaced (full load) at ${resText}. `;
  }

  return head +
    (scene === 'ui-list' ? 'This historical ui-list workload is static; it does not measure scrolling. ' : '') +
    (deviceKey === 'pixel-9-pro'
      ? 'Energy: selected whole-device GPU, prime-CPU and memory rails; not app-exclusive.'
      : 'Energy: process-attributed; not GPU-only.') +
    (entries.every(([, row]) => !finite(row[metric])) ? ' Selected metric is not reported for this backend.' : '');
}
