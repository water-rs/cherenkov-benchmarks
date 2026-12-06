import {metrics, cherenkovHistory, commitPoints, change, finite} from './history.mjs';
import {
  MODES,
  BACKENDS,
  GPU_TARGET_HZ,
  CPU_TARGET_HZ,
  resolveSelection,
  scenesForSelection,
  sceneEntries,
  metricRank,
  referenceLines,
  metricDescription,
  conditionNotice,
} from './snapshot.mjs';

const $ = id => document.getElementById(id);
const colors = {
  'cherenkov': '#2f855a',
  'cherenkov-cpu': '#1d9a8c',
  'skia-metal': '#c06c2b',
  'skia-vulkan': '#c06c2b',
  'skia-cpu': '#d69a4a',
  'vello-classic': '#3b6fd4',
  'vello-hybrid': '#7c5cbf',
  'vello-cpu': '#6b9be0',
};
const number = value => finite(value) ? value.toLocaleString('en-US', {maximumFractionDigits:3, minimumFractionDigits:3}) : '—';
const percent = value => finite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}%` : '—';
const date = value => new Intl.DateTimeFormat('en-US', {dateStyle:'medium',timeStyle:'short',timeZone:'America/New_York'}).format(new Date(value));
const unique = values => [...new Set(values)];
function options(id, entries) {
  const select = $(id), previous = select.value;
  select.replaceChildren(...entries.map(([value, text]) => new Option(text, value)));
  if (entries.some(([value]) => value === previous)) select.value = previous;
  select.disabled = !entries.length;
}
function selected(id) { return $(id).querySelector('[aria-pressed="true"]'); }
function setPressed(id, value) {
  const group = $(id);
  for (const button of group.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.value === value));
  }
}
function switches(id, entries, onChange, common = entries.map(([value]) => value)) {
  const group = $(id), more = document.createElement('details');
  more.className = 'choice-menu metric-more';
  const summary = document.createElement('summary'), list = document.createElement('div');
  summary.textContent = 'More'; list.className = 'metric-options';
  more.append(summary, list); group.replaceChildren();
  entries.forEach(([value, label], index) => {
    const button = document.createElement('button'), primary = common.includes(value);
    button.type = 'button'; button.textContent = label; button.dataset.value = value;
    button.setAttribute('aria-pressed', String(index === 0));
    button.onclick = () => {
      if (button.disabled) return;
      for (const sibling of group.querySelectorAll('button')) sibling.setAttribute('aria-pressed', String(sibling === button));
      summary.textContent = primary ? 'More' : `More · ${label}`;
      summary.classList.toggle('selected', !primary);
      const wasOpen = more.open; more.open = false;
      if (wasOpen) summary.focus();
      onChange(value);
    };
    (primary ? group : list).append(button);
  });
  if (list.children.length) group.append(more);
}

function cell(row, value, className = '') {
  const element = document.createElement('td');
  if (value instanceof Node) element.append(value); else element.textContent = value;
  element.className = className; row.append(element); return element;
}
function link(text, href) { const a = document.createElement('a'); a.textContent = text; a.href = href; return a; }
function paragraph(parent, text) { const p = document.createElement('p'); p.textContent = text; parent.append(p); }
function commitLink(revision, repository = 'water-rs/waterui') { return link(revision.slice(0,9), `https://github.com/${repository}/commit/${revision}`); }
function chartOptions() {
  return {responsive:true, maintainAspectRatio:false, animation:false,
    plugins:{legend:{display:false}},
    scales:{x:{grid:{color:'#eee'},ticks:{color:'#777'}},y:{grid:{color:'#eee'},ticks:{color:'#777'},title:{display:true,color:'#555'}}}};
}
const budgetLabel = {
  id:'budgetLabel',
  afterDraw(chart, _args, opts) {
    const lines = opts?.lines ?? (opts?.display ? [{axis:opts.axis, value:opts.value, text:opts.text, color:opts.color ?? '#888'}] : []);
    if (!lines.length) return;
    const {ctx, chartArea, scales} = chart;
    ctx.save();
    ctx.font = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const placedX = [];
    for (const line of lines) {
      const axis = line.axis ?? opts.axis ?? 'x';
      ctx.fillStyle = line.color ?? '#888';
      if (axis === 'x') {
        const px = scales.x?.getPixelForValue(line.value);
        if (!Number.isFinite(px) || px < chartArea.left || px > chartArea.right) continue;
        const width = ctx.measureText(line.text).width;
        const preferRight = px - 4 - width < chartArea.left;
        const align = preferRight ? 'left' : 'right';
        const tx = preferRight ? px + 4 : px - 4;
        const left = preferRight ? tx : tx - width;
        const right = preferRight ? tx + width : tx;
        let row = 0;
        while (placedX.some(b => b.row === row && !(right + 6 < b.left || left - 6 > b.right))) row += 1;
        placedX.push({row, left, right});
        ctx.textAlign = align;
        ctx.textBaseline = 'top';
        ctx.fillText(line.text, tx, chartArea.top + row * 14);
      } else {
        const py = scales.y?.getPixelForValue(line.value);
        if (!Number.isFinite(py) || py < chartArea.top || py > chartArea.bottom) continue;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(line.text, chartArea.right - 4, py - 4);
      }
    }
    ctx.restore();
  },
};

async function main() {
  const response = await fetch('./data.json');
  if (!response.ok) throw new Error(`Measurements could not be loaded (${response.status}).`);
  const data = await response.json();
  const history = cherenkovHistory(data.history);
  const historyCount = `${history.length} history runs · ${unique(history.map(r => r.device.model_identifier)).length} device models`;
  $('archiveCount').textContent = `${data.runs.length} cross-engine snapshots`;
  Chart.defaults.font.family = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  Chart.defaults.font.size = 12;
  const charts = {history:[], snapshot:[]};
  function panels(kind, scenes, render) {
    charts[kind].forEach(chart => chart.destroy()); charts[kind] = [];
    const container = $(`${kind}Panels`), group = $(`${kind}Scenes`);
    const previous = new Map([...group.querySelectorAll('input')].map(input => [input.value, input.checked]));
    const updateCount = () => { $(`${kind}SceneCount`).textContent = `${group.querySelectorAll('input:checked').length}/${scenes.length}`; };
    container.replaceChildren(); group.replaceChildren();
    for (const scene of scenes) {
      const panel = $(`${kind}Template`).content.firstElementChild.cloneNode(true);
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.value = scene;
      label.append(input, scene);
      const visible = previous.get(scene) ?? true;
      panel.hidden = !visible; input.checked = visible;
      input.onchange = () => {
        panel.hidden = !input.checked; updateCount();
        charts[kind].forEach(chart => chart.resize());
      };
      group.append(label); container.append(panel);
      render(scene, id => panel.querySelector(`[data-part="${id}"]`));
    }
    updateCount();
  }

  function placeMenu(menu) {
    const list = menu.lastElementChild;
    list.style.left = '0px';
    const bounds = list.getBoundingClientRect();
    list.style.left = `${Math.min(0, innerWidth - 16 - bounds.right)}px`;
  }
  document.addEventListener('toggle', event => {
    if (event.target.matches('.choice-menu[open]')) placeMenu(event.target);
  }, true);
  window.addEventListener('resize', () => {
    document.querySelectorAll('.choice-menu[open]').forEach(placeMenu);
  });
  document.addEventListener('click', event => {
    for (const menu of document.querySelectorAll('.choice-menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      for (const menu of document.querySelectorAll('.choice-menu[open]')) {
        menu.open = false; menu.querySelector('summary').focus();
      }
    }
  });
  function view(name) {
    $('archiveCount').textContent = name === 'history' ? historyCount : `${data.runs.length} cross-engine snapshots`;
    for (const key of ['history','snapshot']) {
      $(`${key}View`).hidden = key !== name;
      $(`${key}Tab`).setAttribute('aria-pressed',String(key === name));
    }
    charts[name].forEach(chart => chart.resize());
  }
  $('historyTab').onclick = () => view('history');
  $('snapshotTab').onclick = () => view('snapshot');
  options('historyDevice', unique(history.map(r => r.device.model_identifier)).map(id => {
    const d = history.find(r => r.device.model_identifier === id).device;
    return [id, `${d.model} · ${id}`];
  }));
  switches('historyMetric', metrics.map(m => [m.id, m.label]), renderHistory,
    ['latency-p50','latency-p99','gpu-p50','cpu-p50','process','gpu-energy','process-energy']);

  function deviceRows() { return history.filter(r => r.device.model_identifier === $('historyDevice').value); }
  const conditionSelection = new Map();
  function renderHistory() {
    panels('history', unique(deviceRows().map(r => r.scene)), (scene, part) => {
      const rows = deviceRows().filter(r => r.scene === scene);
      const conditions = part('historyConditions');
      const keys = unique(rows.map(r => r.comparison_key));
      conditions.replaceChildren(...keys.map((key, index) => {
        const r = rows.find(r => r.comparison_key === key), config = r.configuration;
        return new Option(`${r.engine === 'cherenkov-cpu' ? 'CPU' : 'GPU'} · ${r.width} × ${r.height} · ${config.rate_hz ?? 'unpaced'} Hz · ${config.mode ?? (config.clocks ? 'fixed clocks' : 'recorded configuration')} · set ${index + 1}`, key);
      }));
      const saved = conditionSelection.get(scene);
      if (keys.includes(saved)) conditions.value = saved;
      const chartConfig = chartOptions();
      chartConfig.interaction = {mode:'index',intersect:false};
      chartConfig.scales.x.title = {display:true,text:'Commit · first measurement order',color:'#777'};
      const trend = new Chart(part('historyChart'), {type:'line',data:{labels:[],datasets:[]},options:chartConfig,plugins:[budgetLabel]});
      charts.history.push(trend);
      const draw = () => drawHistory(rows.filter(r => r.comparison_key === conditions.value), part, trend, scene);
      conditions.onchange = () => { conditionSelection.set(scene, conditions.value); draw(); }; draw();
    });
  }
  function drawHistory(rows, part, trend, scene) {
    const metric = metrics.find(m => m.id === selected('historyMetric').dataset.value);
    const points = commitPoints(rows,metric);
    const hasValues = points.some(p => finite(p.value));
    part('historyChartBox').hidden = !hasValues;
    part('historyCaption').hidden = !hasValues;
    const first = points[0]?.value, last = points.at(-1)?.value;
    const delta = change(last,first);
    part('metricTitle').textContent = `${scene} · ${metric.label} · ${metric.unit}`;
    part('historyContext').textContent = rows.length ? `${rows[0].device.model} · ${rows[0].scene} · ${rows[0].engine}` : 'No archived measurements for this selection.';
    part('historyDelta').textContent = points.length > 1 ? percent(delta) : '—';
    part('historyDelta').className = delta < 0 ? 'improved' : delta > 0 ? 'regressed' : '';
    part('pointCount').textContent = `${points.length} commits · ${rows.length} runs`;
    const isCpuHistory = rows[0]?.engine === 'cherenkov-cpu';
    const targetHz = isCpuHistory ? CPU_TARGET_HZ : GPU_TARGET_HZ;
    const targetMs = 1000 / targetHz;
    const targetColor = isCpuHistory ? '#1d9a8c' : '#888';
    const color = colors[rows[0]?.engine] ?? '#555';
    trend.data.labels = points.map(p => p.revision.slice(0,9));
    trend.data.datasets = [
      {label:'Run minimum',data:points.map(p => p.low),borderWidth:0,pointRadius:0},
      {label:'Run range',data:points.map(p => p.high),borderWidth:0,pointRadius:0,fill:'-1',backgroundColor:color+'20'},
      {label:'Median',data:points.map(p => p.value),borderColor:color,backgroundColor:color,borderWidth:2,pointRadius:4,pointHoverRadius:6,spanGaps:false,tension:0},
      ...(metric.unit === 'ms' ? [{label:`${targetHz} Hz (${targetMs.toFixed(2)} ms)`,data:points.map(() => targetMs),borderColor:targetColor,borderDash:[6,4],borderWidth:1.5,pointRadius:0,fill:false}] : []),
    ];
    trend.options.plugins.budgetLabel = metric.unit === 'ms'
      ? {lines:[{axis:'y', value:targetMs, text:`${targetHz} Hz`, color:targetColor}]}
      : {lines:[]};
    trend.options.scales.y.beginAtZero = $('zeroAxis').checked;
    trend.options.scales.y.title.text = `${metric.unit} · ${$('zeroAxis').checked ? 'zero baseline' : 'scaled to measured range'}`;
    trend.options.plugins.tooltip = {filter:item => item.datasetIndex === 2,callbacks:{
      title:items => points[items[0].dataIndex].revision.slice(0,12),
      label:item => `${metric.label}: ${number(item.parsed.y)} ${metric.unit}`,
      afterLabel:item => { const p = points[item.dataIndex]; return [`Run range: ${number(p.low)}–${number(p.high)}`,`${p.count}/${p.total} runs have this metric`, `First measured: ${date(p.first)}`]; },
    }};
    trend.update();
    const notices = [];
    if (!hasValues) notices.push(metric.id.startsWith('latency-') ? 'Completion latency has not been measured.' : 'This metric is unavailable.');
    else if (points.length === 1) notices.push('Only one measured commit: no trend can be inferred yet.');
    if (hasValues && points.some(p => p.count < p.total)) notices.push('Some runs lack this metric. Missing values are not plotted as zero.');
    if (rows.some(r => r.configuration.mode === 'screening')) notices.push('Screening measurements: not a controlled idle-host comparison.');
    if (metric.id === 'gpu-energy') notices.push('Whole-device GPU rail energy includes other GPU users; it is not application-exclusive energy.');
    if (metric.id === 'process-energy') notices.push('Process-attributed energy is not GPU-only energy.');
    part('historyNotice').textContent = notices.join(' ');
    const conditions = part('conditionsText'); conditions.replaceChildren();
    if (rows.length) {
      const r = rows[0];
      paragraph(conditions, `${r.device.model} (${r.device.model_identifier}) · ${r.device.os} · ${r.device.gpu}`);
      paragraph(conditions, `Adapter: ${r.adapter.backend ?? 'unspecified'} · ${r.adapter.target_format ?? 'unspecified format'} · ${r.adapter.driver_info || 'driver version not separately reported'}`);
      for (const limitation of unique(rows.flatMap(r => r.metadata.limitations ?? []))) paragraph(conditions,limitation);
      const pre = document.createElement('pre'); pre.textContent = JSON.stringify(r.configuration,null,2); conditions.append(pre);
    }
    part('historyRows').replaceChildren();
    for (const point of points) {
      const tr = document.createElement('tr'); const diff = change(point.value,first);
      cell(tr,commitLink(point.revision,point.runs[0].metadata.source.repository));
      cell(tr,date(point.first)); cell(tr,number(point.value)); cell(tr,`${number(point.low)}–${number(point.high)}`);
      cell(tr,percent(diff),diff < 0 ? 'improved' : diff > 0 ? 'regressed' : ''); cell(tr,`${point.count}/${point.total}`);
      const details = document.createElement('details'), summary = document.createElement('summary'); summary.textContent = 'Raw JSON'; details.append(summary);
      point.runs.forEach((r,i) => details.append(link(`Run ${i+1} · ${date(r.metadata.recorded_at)}`,`https://github.com/water-rs/cherenkov-benchmarks/blob/main/${r.raw}`)));
      cell(tr,details); part('historyRows').append(tr);
    }
  }
  $('historyDevice').onchange = renderHistory;
  $('zeroAxis').onchange = renderHistory;
  renderHistory();

  if (!data.runs.length) {
    $('snapshotView').replaceChildren();
    paragraph($('snapshotView'), 'No cross-engine measurements yet.');
    return;
  }

  let preferredMode = 'unpaced';
  let preferredBackend = 'all';

  switches('snapshotMode', MODES, value => {
    preferredMode = value;
    renderSnapshot('mode');
  });
  for (const button of $('snapshotMode').querySelectorAll('button')) {
    button.title = button.dataset.value === 'unpaced'
      ? 'Full load (back-to-back, uncapped frame rate)'
      : 'Paced frame rate (GPU 120 Hz / CPU 60 Hz)';
  }
  switches('snapshotBackend', BACKENDS, value => {
    preferredBackend = value;
    renderSnapshot('backend');
  });
  switches('snapshotMetric', [
    ['latency_p50_ms','Latency p50'], ['frame_p50_ms','Frame p50'], ['latency_p99_ms','Latency p99'], ['frame_p99_ms','Frame p99'],
    ['gpu_p50_ms','GPU p50'], ['cpu_p50_ms','CPU p50'], ['achieved_hz','Achieved Hz'],
    ['energy_mj','Energy'], ['process_mem_mib','Process memory'], ['driver_gpu_mem_mib','Driver GPU memory'],
  ], () => renderSnapshot('mode'), ['cpu_p50_ms','latency_p50_ms','latency_p99_ms','gpu_p50_ms','frame_p50_ms','frame_p99_ms','achieved_hz','energy_mj','process_mem_mib']);
  options('snapshotRun',data.runs.map((r,i) => {
    const stamp = r.provenance.commit_date || r.provenance.recorded_at || r.provenance.date;
    const label = stamp && stamp.includes('T') ? date(stamp) : (stamp ?? r.provenance.run_id);
    const sha = (r.provenance.commit ?? '').slice(0, 10);
    return [String(i), sha ? `${label} · ${sha}` : label];
  }));
  $('snapshotRun').value = String(data.runs.length-1);
  function selectSnapshotDevice() {
    const run = data.runs[Number($('snapshotRun').value)];
    options('snapshotDevice',Object.keys(run.devices).map(d => [d,run.provenance.devices[d].name]));
    renderSnapshot('snapshot');
  }
  function renderSnapshot(priority = 'mode') {
    const run = data.runs[Number($('snapshotRun').value)], deviceKey = $('snapshotDevice').value;
    const deviceData = run.devices[deviceKey];
    const resolved = resolveSelection(deviceData, preferredMode, preferredBackend, priority);
    const {mode, backend, modeData} = resolved;
    setPressed('snapshotMode', mode);
    setPressed('snapshotBackend', backend);
    for (const button of $('snapshotMode').querySelectorAll('button')) {
      const available = resolved.availableModes.includes(button.dataset.value);
      button.disabled = !available;
    }
    for (const button of $('snapshotBackend').querySelectorAll('button')) {
      const id = button.dataset.value;
      if (id === 'all') {
        button.disabled = !resolved.canCompareAny;
        button.title = resolved.canCompareAny
          ? 'Compare GPU and CPU engines directly at identical resolution'
          : 'Direct GPU + CPU comparison requires both backends measured at the same resolution in the same mode';
      } else if (id === 'gpu') {
        button.disabled = !resolved.hasGpuAny;
        button.title = 'GPU engines only (120 Hz budget line)';
      } else {
        button.disabled = !resolved.hasCpuAny;
        button.title = 'CPU engines only (60 Hz budget line)';
      }
    }

    const metric = selected('snapshotMetric').dataset.value;
    $('snapshotCommit').replaceChildren('Source ',commitLink(run.provenance.commit));
    const scenes = scenesForSelection(modeData, backend);
    const lines = referenceLines({metric, mode, backend});

    panels('snapshot', scenes, (scene, part) => {
      const entries = sceneEntries(modeData, backend, scene);
      entries.sort((a,b) => {
        const [ga, va] = metricRank(a[1], metric, mode, backend);
        const [gb, vb] = metricRank(b[1], metric, mode, backend);
        return ga !== gb ? ga - gb : va - vb;
      });
      part('comparisonChartBox').style.height = entries.length > 4 ? '360px' : '290px';
      const barOptions = chartOptions(); barOptions.indexAxis = 'y'; barOptions.scales.x.beginAtZero = true;
      barOptions.plugins.tooltip = {filter:item => item.datasetIndex === 0};
      const bars = new Chart(part('comparisonChart'), {type:'bar',data:{labels:[],datasets:[]},options:barOptions,plugins:[budgetLabel]});
      charts.snapshot.push(bars);

      const unit = metric.endsWith('_ms') ? 'ms' : metric === 'achieved_hz' ? 'Hz' : metric.endsWith('_mib') ? 'MiB' : 'mJ/frame';
      part('snapshotTitle').textContent = `${scene} · ${selected('snapshotMetric').textContent} · ${unit}`;
      part('snapshotCaption').textContent = `Median of three independent rounds. ${metricDescription(metric, mode, backend)}`;
      bars.data.labels = entries.map(([engine]) => engine);
      bars.data.datasets = [
        {data:entries.map(([,r]) => finite(r[metric]) ? r[metric] : null),backgroundColor:entries.map(([e]) => colors[e] ?? '#777'),barThickness:18},
        ...lines.map(line => ({
          type:'line',
          label:line.label,
          data:entries.map(() => line.value),
          borderColor:line.color,
          borderDash:[6,4],
          borderWidth:1.5,
          pointRadius:0,
        })),
      ];
      bars.options.plugins.budgetLabel = {
        lines: lines.map(line => ({axis:'x', value:line.value, text:line.shortLabel, color:line.color})),
      };
      bars.update();
      const devMeta = run.provenance.devices?.[deviceKey] ?? {};
      part('snapshotNote').textContent = conditionNotice({
        mode,
        backend,
        modeData,
        scene,
        deviceKey,
        entries,
        metric,
        fallbackResolution: devMeta.native_resolution ?? 'native',
      });
      part('snapshotRows').replaceChildren();
      for (const [engine,r] of entries) {
        const tr = document.createElement('tr'), name = document.createElement('span'), dot = document.createElement('span');
        dot.className = 'engine-dot'; dot.style.backgroundColor = colors[engine] ?? '#777'; name.append(dot,engine); cell(tr,name);
        for (const key of ['latency_p50_ms','latency_p99_ms','frame_p50_ms','gpu_p50_ms','gpu_p99_ms','cpu_p50_ms','achieved_hz','missed_deadlines','energy_mj','process_mem_mib','driver_gpu_mem_mib']) {
          cell(tr, key.startsWith('gpu_p') && !finite(r[key]) ? (r.gpu_timing_unavailable ?? 'Unavailable') : number(r[key]));
        }
        part('snapshotRows').append(tr);
      }
    });
  }
  $('snapshotRun').onchange = selectSnapshotDevice;
  $('snapshotDevice').onchange = () => renderSnapshot('snapshot');
  selectSnapshotDevice();
}
main().catch(error => { $('error').hidden = false; $('error').textContent = error.message; });
