#!/usr/bin/env python3
"""
Aggregates raw JSON runs under runs/<run_id>/ into runs/<run_id>/summary.json
and docs/data.json for the interactive GitHub Pages dashboard.
"""
import hashlib
import json
import os
import statistics
from pathlib import Path

from archive import timing_samples

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNS_DIR = os.path.join(REPO_ROOT, "runs")
DOCS_DIR = os.path.join(REPO_ROOT, "docs")
SCENES = ["chart", "text-page", "ui-list", "map", "effects"]
IPAD_GPU_ENGINES = ["cherenkov", "skia-metal", "vello-classic", "vello-hybrid"]
PIXEL_GPU_ENGINES = ["cherenkov", "skia-vulkan", "vello-classic", "vello-hybrid"]
CPU_ENGINES = ["cherenkov-cpu", "skia-cpu", "vello-cpu"]


def p50(vals):
    return statistics.median(vals) if vals and all(v is not None for v in vals) else None


def p99(vals):
    if not vals:
        return None
    s = sorted(vals)
    idx = min(len(s) - 1, int(round(0.99 * (len(s) - 1))))
    return s[idx]


def parse_measure_json(path):
    with open(path) as f:
        document = json.load(f)
    d = document.get("report", document)
    samples = d.get("samples", [])
    timing = timing_samples(d)
    cpu, gpu, latency = timing["cpu"], timing["gpu"], timing["latency"]
    frame = [
        sample["completion_interval_seconds"] * 1000
        for sample in samples
        if sample.get("completion_interval_seconds") is not None
    ]
    pacing = d.get("pacing") or {}
    frame_p50_ms = p50(frame)
    achieved_hz = pacing.get("achieved_hz")
    if achieved_hz is None:
        completed = [
            sample["completed_seconds"]
            for sample in samples
            if sample.get("completed_seconds") is not None
        ]
        if len(completed) >= 2 and completed[-1] > completed[0]:
            achieved_hz = (len(completed) - 1) / (completed[-1] - completed[0])
        elif frame_p50_ms is not None and frame_p50_ms > 0:
            achieved_hz = 1000.0 / frame_p50_ms

    energy = d.get("energy") or {}
    rails = energy.get("rails") or {}
    if "S2S_VDD_G3D" in rails:
        gpu_mj = ((rails.get("S2S_VDD_G3D") or {}).get("joules_per_frame") or 0.0) * 1000.0
        cpu_big_mj = ((rails.get("S3M_VDD_CPUCL2") or {}).get("joules_per_frame") or 0.0) * 1000.0
        ddr_mj = sum(
            ((rails.get(k) or {}).get("joules_per_frame") or 0.0) * 1000.0
            for k in ["L21S_VDD2L_MEM", "S4S_VDD2H_MEM", "S5S_VDDQ_MEM", "S1M_VDD_MIF"]
        )
        energy_mj = gpu_mj + cpu_big_mj + ddr_mj
    else:
        jpf = energy.get("joules_per_frame")
        if jpf is None and "process" in rails:
            jpf = (rails["process"] or {}).get("joules_per_frame")
        if jpf is None and energy.get("task_joules") is not None and samples:
            jpf = energy["task_joules"] / len(samples)
        energy_mj = (jpf or 0.0) * 1000.0
        gpu_mj = None

    steady = (d.get("memory") or {}).get("steady") or {}
    proc = steady.get("process") or {}
    phys_mib = (
        ((proc.get("phys_footprint_bytes") or {}).get("measured") or 0)
        or ((proc.get("pss_bytes") or {}).get("measured") or 0)
    ) / (1024.0 * 1024.0)
    gpu_mem_mib = (
        ((proc.get("metal_allocated_bytes") or {}).get("measured") or 0)
        or ((proc.get("gpu_mem_bytes") or {}).get("measured") or 0)
    ) / (1024.0 * 1024.0)

    return {
        "width": d.get("width"),
        "height": d.get("height"),
        "requested_hz": pacing.get("requested_hz"),
        "prepare_ms": (d.get("prepare_seconds") or 0.0) * 1000.0,
        "cpu_p50_ms": p50(cpu),
        "gpu_timing_unavailable": d.get("gpu_timing_unavailable"),
        "gpu_p50_ms": p50(gpu),
        "gpu_p99_ms": p99(gpu),
        "latency_p50_ms": p50(latency),
        "latency_p99_ms": p99(latency),
        "frame_p50_ms": frame_p50_ms,
        "frame_p99_ms": p99(frame),
        "achieved_hz": achieved_hz,
        "missed_deadlines": pacing.get("missed_deadlines"),
        "energy_mj": energy_mj,
        "gpu_rail_mj": gpu_mj,
        "process_mem_mib": phys_mib,
        "driver_gpu_mem_mib": gpu_mem_mib,
    }


def _aggregate_gpu_rounds(rounds, include_gpu_rail=False, override_gpu_mem_mib=None):
    row = {
        "width": rounds[0]["width"],
        "height": rounds[0]["height"],
        "requested_hz": rounds[0]["requested_hz"],
        "gpu_timing_unavailable": rounds[0]["gpu_timing_unavailable"],
        "gpu_p50_ms": p50([x["gpu_p50_ms"] for x in rounds]),
        "gpu_p99_ms": p50([x["gpu_p99_ms"] for x in rounds]),
        "cpu_p50_ms": p50([x["cpu_p50_ms"] for x in rounds]),
        "latency_p50_ms": p50([x["latency_p50_ms"] for x in rounds]),
        "latency_p99_ms": p50([x["latency_p99_ms"] for x in rounds]),
        "frame_p50_ms": p50([x["frame_p50_ms"] for x in rounds]),
        "frame_p99_ms": p50([x["frame_p99_ms"] for x in rounds]),
        "achieved_hz": p50([x["achieved_hz"] for x in rounds]),
        "missed_deadlines": p50([x["missed_deadlines"] for x in rounds]),
        "energy_mj": p50([x["energy_mj"] for x in rounds]),
        "process_mem_mib": p50([x["process_mem_mib"] for x in rounds]),
        "driver_gpu_mem_mib": (
            override_gpu_mem_mib
            if override_gpu_mem_mib is not None
            else p50([x["driver_gpu_mem_mib"] for x in rounds])
        ),
    }
    if include_gpu_rail:
        row["gpu_rail_mj"] = p50([x["gpu_rail_mj"] for x in rounds])
    return row


def _aggregate_cpu_rounds(rounds):
    return {
        "width": rounds[0]["width"],
        "height": rounds[0]["height"],
        "requested_hz": rounds[0]["requested_hz"],
        "cpu_p50_ms": p50([x["cpu_p50_ms"] for x in rounds]),
        "latency_p50_ms": p50([x["latency_p50_ms"] for x in rounds]),
        "latency_p99_ms": p50([x["latency_p99_ms"] for x in rounds]),
        "frame_p50_ms": p50([x["frame_p50_ms"] for x in rounds]),
        "frame_p99_ms": p50([x["frame_p99_ms"] for x in rounds]),
        "achieved_hz": p50([x["achieved_hz"] for x in rounds]),
        "missed_deadlines": p50([x["missed_deadlines"] for x in rounds]),
        "energy_mj": p50([x["energy_mj"] for x in rounds]),
        "process_mem_mib": p50([x["process_mem_mib"] for x in rounds]),
    }


def _finalize_device_data(modes):
    data = {"modes": modes}
    default_gpu = modes.get("paced", {}).get("gpu") or modes.get("unpaced", {}).get("gpu")
    default_cpu = modes.get("unpaced", {}).get("cpu") or modes.get("paced", {}).get("cpu")
    if default_gpu is not None:
        data["gpu"] = default_gpu
    if default_cpu is not None:
        data["cpu"] = default_cpu
    return data


def aggregate_run(run_dir):
    prov_path = os.path.join(run_dir, "provenance.json")
    if os.path.exists(prov_path):
        with open(prov_path) as f:
            prov = json.load(f)
    else:
        prov = {}
    out = {"provenance": prov, "devices": {}}

    # iPad Pro M4
    ipad_dir = os.path.join(run_dir, "ipad-pro-m4")
    if os.path.isdir(ipad_dir):
        ipad_modes = {}
        mode_specs = [
            ("paced", "gpu", ["gpu-paced", "gpu"], IPAD_GPU_ENGINES),
            ("unpaced", "gpu", ["gpu-unpaced"], IPAD_GPU_ENGINES),
            ("paced", "cpu", ["cpu-paced"], CPU_ENGINES),
            ("unpaced", "cpu", ["cpu-unpaced", "cpu"], CPU_ENGINES),
        ]
        for mode_key, backend_key, candidates, engines in mode_specs:
            subdir = next((c for c in candidates if os.path.isdir(os.path.join(ipad_dir, c))), None)
            if subdir is None:
                continue
            bucket = {}
            for sc in SCENES:
                bucket[sc] = {}
                for eng in engines:
                    rounds = [
                        parse_measure_json(os.path.join(ipad_dir, subdir, f"r{r}", f"{sc}-{eng}", "measure.json"))
                        for r in range(3)
                    ]
                    if backend_key == "gpu":
                        mem_path = os.path.join(ipad_dir, "metal-mem", f"{sc}-{eng}", "measure.json")
                        metal_mib = (
                            parse_measure_json(mem_path)["driver_gpu_mem_mib"]
                            if os.path.exists(mem_path)
                            else None
                        )
                        bucket[sc][eng] = _aggregate_gpu_rounds(rounds, override_gpu_mem_mib=metal_mib)
                    else:
                        bucket[sc][eng] = _aggregate_cpu_rounds(rounds)
            ipad_modes.setdefault(mode_key, {})[backend_key] = bucket
        out["devices"]["ipad-pro-m4"] = _finalize_device_data(ipad_modes)

    # Pixel 9 Pro
    p9_dir = os.path.join(run_dir, "pixel-9-pro")
    references = prov.get("reports", {}).get("pixel-9-pro")

    def pixel_has(filename):
        if references is not None:
            return filename in references
        return os.path.isfile(os.path.join(p9_dir, filename))

    def pixel_report(filename):
        path = (
            os.path.join(REPO_ROOT, references[filename])
            if references is not None
            else os.path.join(p9_dir, filename)
        )
        return parse_measure_json(path)

    if os.path.isdir(p9_dir) or references is not None:
        p9_modes = {}
        mode_specs = [
            ("paced", "gpu", ["gpu-paced", "gpu"], PIXEL_GPU_ENGINES),
            ("unpaced", "gpu", ["gpu-unpaced"], PIXEL_GPU_ENGINES),
            ("paced", "cpu", ["cpu-paced"], CPU_ENGINES),
            ("unpaced", "cpu", ["cpu-unpaced", "cpu"], CPU_ENGINES),
        ]
        for mode_key, backend_key, candidates, engines in mode_specs:
            prefix = next(
                (c for c in candidates if pixel_has(f"{c}_r0_{SCENES[0]}_{engines[0]}.json")),
                None,
            )
            if prefix is None:
                continue
            bucket = {}
            for sc in SCENES:
                bucket[sc] = {}
                for eng in engines:
                    rounds = [
                        pixel_report(f"{prefix}_r{r}_{sc}_{eng}.json")
                        for r in range(3)
                    ]
                    if backend_key == "gpu":
                        bucket[sc][eng] = _aggregate_gpu_rounds(rounds, include_gpu_rail=True)
                    else:
                        bucket[sc][eng] = _aggregate_cpu_rounds(rounds)
            p9_modes.setdefault(mode_key, {})[backend_key] = bucket
        out["devices"]["pixel-9-pro"] = _finalize_device_data(p9_modes)

    return out


def _backend_resolution_label(backend_map, fallback):
    for scenes in backend_map.values():
        for row in scenes.values():
            w, h = row.get("width"), row.get("height")
            if w and h:
                return f"{w}×{h}"
    return fallback


def render_svgs(latest_run, assets_dir):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    os.makedirs(assets_dir, exist_ok=True)
    plt.rcParams.update({
        "font.family": "sans-serif",
        "font.size": 10,
        "axes.titlesize": 12,
        "axes.titleweight": "bold",
        "axes.labelsize": 10,
        "figure.facecolor": "#FFFFFF",
        "axes.facecolor": "#F8FAFC",
        "axes.edgecolor": "#CBD5E1",
        "axes.grid": True,
        "grid.color": "#E2E8F0",
        "grid.linestyle": "--",
        "grid.alpha": 0.8,
    })

    colors_gpu = {
        "cherenkov": "#2563EB",
        "skia-metal": "#10B981",
        "skia-vulkan": "#10B981",
        "vello-classic": "#F59E0B",
        "vello-hybrid": "#8B5CF6",
    }
    colors_cpu = {
        "cherenkov-cpu": "#0D9488",
        "skia-cpu": "#D97706",
        "vello-cpu": "#60A5FA",
    }

    x = np.arange(len(SCENES))
    width = 0.20
    width_cpu = 0.25

    for dev_key, dev_name in [
        ("ipad-pro-m4", "iPad Pro 13-inch (M4 Metal)"),
        ("pixel-9-pro", "Pixel 9 Pro (Tensor G4 / Mali-G715 Vulkan)"),
    ]:
        if dev_key not in latest_run["devices"]:
            continue
        dev = latest_run["devices"][dev_key]
        gpu_engines = list(dev["gpu"]["chart"].keys())
        cpu_engines = list(dev["cpu"]["chart"].keys())
        gpu_res = _backend_resolution_label(dev["gpu"], "native")
        cpu_res = _backend_resolution_label(dev["cpu"], "native")

        # GPU Timing SVG
        fig, axes = plt.subplots(1, 2, figsize=(15, 5.6))
        fig.suptitle(f"{dev_name} ({gpu_res} @ 120 Hz) — GPU Execution & Completion Latency (lower is better)", fontsize=14, fontweight="bold", y=0.98)
        for idx, (mkey, mtitle) in enumerate([
            ("gpu_p50_ms", "GPU Execution Time p50 (ms)"),
            ("latency_p50_ms", "Encode-to-completion Latency p50 (ms)"),
        ]):
            ax = axes[idx]
            for i, eng in enumerate(gpu_engines):
                vals = [dev["gpu"][sc][eng][mkey] for sc in SCENES]
                vals = [v if v is not None else np.nan for v in vals]
                bars = ax.bar(x + (i - 1.5) * width, vals, width, label=eng, color=colors_gpu[eng], edgecolor="white", linewidth=0.6, zorder=3)
                for bar, v in zip(bars, vals):
                    if not np.isfinite(v):
                        continue
                    ax.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + (max(v for v in vals if np.isfinite(v)) * 0.02), f"{v:.2f}" if v < 10 else f"{v:.1f}", ha="center", va="bottom", fontsize=7.5, fontweight="bold")
            ax.axhline(1000.0 / 120.0, color="#EF4444", linestyle=":", linewidth=1.4, label="120 Hz Budget (8.33 ms)", zorder=4)
            ax.set_title(mtitle, pad=10)
            ax.set_ylabel("Milliseconds (ms)")
            ax.set_xticks(x)
            ax.set_xticklabels(SCENES, fontweight="bold")
            ax.set_ylim(0, max(12, ax.get_ylim()[1] * 1.15))
            ax.legend(frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=8.5, loc="upper left")
        plt.tight_layout(rect=[0, 0, 1, 0.93])
        plt.savefig(os.path.join(assets_dir, f"{dev_key}_gpu_timing.svg"))
        plt.close()

        # GPU Energy & Memory SVG
        fig, axes = plt.subplots(1, 3, figsize=(19.5, 5.8))
        fig.suptitle(f"{dev_name} ({gpu_res} @ 120 Hz) — Energy & Unified Driver GPU Memory (lower is better)", fontsize=14, fontweight="bold", y=0.98)
        for idx, (mkey, mtitle, ylabel, fmt) in enumerate([
            ("energy_mj", "Energy per Frame", "mJ / frame", "{:.2f}"),
            ("driver_gpu_mem_mib", "Driver GPU Memory (MTLDevice / dumpsys gpumem)", "MiB (Steady)", "{:.1f}"),
            ("process_mem_mib", "Process Memory (phys_footprint / PSS)", "MiB (Steady)", "{:.1f}"),
        ]):
            ax = axes[idx]
            all_vals = []
            for i, eng in enumerate(gpu_engines):
                vals = [dev["gpu"][sc][eng][mkey] for sc in SCENES]
                vals = [v if v is not None else np.nan for v in vals]
                all_vals.extend(v for v in vals if np.isfinite(v))
            panel_max = max(all_vals) if all_vals else 1.0
            for i, eng in enumerate(gpu_engines):
                vals = [dev["gpu"][sc][eng][mkey] for sc in SCENES]
                vals = [v if v is not None else np.nan for v in vals]
                bars = ax.bar(x + (i - 1.5) * width, vals, width, label=eng, color=colors_gpu[eng], edgecolor="white", linewidth=0.6, zorder=3)
                for bar, v in zip(bars, vals):
                    if not np.isfinite(v):
                        continue
                    ax.text(
                        bar.get_x() + bar.get_width() / 2,
                        bar.get_height() + (panel_max * 0.025),
                        fmt.format(v),
                        ha="center",
                        va="bottom",
                        fontsize=6.8,
                        fontweight="bold",
                        rotation=25 if panel_max >= 100 else 0,
                    )
            ax.set_title(mtitle, pad=10)
            ax.set_ylabel(ylabel)
            ax.set_xticks(x)
            ax.set_xticklabels(SCENES, fontweight="bold")
            ax.set_ylim(0, panel_max * 1.32)
            ax.legend(frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=7.8, loc="upper left", ncol=2)
        plt.tight_layout(rect=[0, 0, 1, 0.93])
        plt.savefig(os.path.join(assets_dir, f"{dev_key}_gpu_energy_memory.svg"))
        plt.close()

        # CPU Rasterizer SVG
        fig, axes = plt.subplots(1, 2, figsize=(14.5, 5.4))
        fig.suptitle(f"{dev_name} — CPU Rasterizers at {cpu_res} Unpaced (lower is better)", fontsize=14, fontweight="bold", y=0.98)
        for idx, (mkey, mtitle, ylabel, fmt) in enumerate([
            ("cpu_p50_ms", "CPU Render Time p50 (ms)", "Milliseconds (ms)", "{:.1f}"),
            ("process_mem_mib", "Process Memory (MiB)", "MiB (Steady)", "{:.1f}"),
        ]):
            ax = axes[idx]
            for i, eng in enumerate(cpu_engines):
                vals = [dev["cpu"][sc][eng][mkey] for sc in SCENES]
                vals = [v if v is not None else np.nan for v in vals]
                bars = ax.bar(x + (i - 1.0) * width_cpu, vals, width_cpu, label=eng, color=colors_cpu[eng], edgecolor="white", linewidth=0.6, zorder=3)
                for bar, v in zip(bars, vals):
                    if not np.isfinite(v):
                        continue
                    ax.text(bar.get_x() + bar.get_width() / 2, bar.get_height() + (max(v for v in vals if np.isfinite(v)) * 0.02), fmt.format(v), ha="center", va="bottom", fontsize=8, fontweight="bold")
            if mkey == "cpu_p50_ms":
                ax.axhline(1000.0 / 60.0, color="#0D9488", linestyle=":", linewidth=1.4, label="60 Hz Budget (16.67 ms)", zorder=4)
                ax.set_ylim(0, max(20, ax.get_ylim()[1] * 1.15))
            else:
                ax.set_ylim(0, ax.get_ylim()[1] * 1.15)
            ax.set_title(mtitle, pad=10)
            ax.set_ylabel(ylabel)
            ax.set_xticks(x)
            ax.set_xticklabels(SCENES, fontweight="bold")
            ax.legend(frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=8.5, loc="upper left")
        plt.tight_layout(rect=[0, 0, 1, 0.93])
        plt.savefig(os.path.join(assets_dir, f"{dev_key}_cpu_comparison.svg"))
        plt.close()

        # Combined GPU vs CPU Unpaced SVG (when both measured at identical resolution)
        unpaced = dev.get("modes", {}).get("unpaced", {})
        if "gpu" in unpaced and "cpu" in unpaced:
            u_gpu_res = _backend_resolution_label(unpaced["gpu"], "")
            u_cpu_res = _backend_resolution_label(unpaced["cpu"], "")
            if u_gpu_res and u_gpu_res == u_cpu_res:
                combined_engines = [
                    *[(eng, unpaced["gpu"], colors_gpu[eng]) for eng in gpu_engines],
                    *[(eng, unpaced["cpu"], colors_cpu[eng]) for eng in cpu_engines],
                ]
                fig, ax = plt.subplots(figsize=(15.5, 5.6))
                w = 0.115
                offset_mid = (len(combined_engines) - 1) / 2.0
                for i, (eng, src, col) in enumerate(combined_engines):
                    vals = [src[sc][eng]["latency_p50_ms"] for sc in SCENES]
                    vals = [v if v is not None else np.nan for v in vals]
                    ax.bar(x + (i - offset_mid) * w, vals, w, label=eng, color=col, edgecolor="white", linewidth=0.5, zorder=3)
                ax.axhline(1000.0 / 120.0, color="#EF4444", linestyle=":", linewidth=1.3, label="GPU 120 Hz (8.33 ms)", zorder=4)
                ax.axhline(1000.0 / 60.0, color="#0D9488", linestyle=":", linewidth=1.3, label="CPU 60 Hz (16.67 ms)", zorder=4)
                ax.set_title(f"{dev_name} ({u_gpu_res}, Unpaced Full Load) — GPU vs CPU Latency p50 (lower is better)", pad=10)
                ax.set_ylabel("Milliseconds (ms)")
                ax.set_xticks(x)
                ax.set_xticklabels(SCENES, fontweight="bold")
                ax.set_ylim(0, max(20, ax.get_ylim()[1] * 1.15))
                ax.legend(frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=8, loc="upper left", ncol=3)
                plt.tight_layout()
                plt.savefig(os.path.join(assets_dir, f"{dev_key}_gpu_vs_cpu_unpaced.svg"))
                plt.close()


def build_dashboard(docs):
    """Publish one content-addressed asset graph, including module dependencies."""
    assets = docs / "assets"
    assets.mkdir(exist_ok=True)

    def publish(name, content):
        source = Path(name)
        digest = hashlib.sha256(content).hexdigest()
        filename = f"{source.stem}.{digest}{source.suffix}"
        (assets / filename).write_bytes(content)
        return filename

    history = publish("history.mjs", (docs / "history.mjs").read_bytes())
    snapshot_src = (docs / "snapshot.mjs").read_text().replace("'./history.mjs'", repr("./" + history))
    snapshot = publish("snapshot.mjs", snapshot_src.encode())
    data = publish("data.json", (docs / "data.json").read_bytes())
    style = publish("style.css", (docs / "style.css").read_bytes())
    dashboard = (docs / "dashboard.mjs").read_text()
    dashboard = dashboard.replace("'./history.mjs'", repr("./" + history))
    dashboard = dashboard.replace("'./snapshot.mjs'", repr("./" + snapshot))
    dashboard = dashboard.replace("fetch('./data.json')", f"fetch(new URL('./{data}', import.meta.url))")
    module = publish("dashboard.mjs", dashboard.encode())
    html = (docs / "index.template.html").read_text()
    html = html.replace('href="style.css"', f'href="assets/{style}"')
    html = html.replace('src="dashboard.mjs"', f'src="assets/{module}"')
    (docs / "index.html").write_text(html)


def _run_sort_key(run):
    from datetime import datetime, timezone
    prov = run.get("provenance") or {}
    raw_ts = prov.get("commit_date") or prov.get("recorded_at") or ""
    if raw_ts:
        dt = datetime.fromisoformat(raw_ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        ts = dt.timestamp()
    else:
        ts = 0.0
    return (ts, prov.get("run_id") or "")


def main():
    import sys
    all_runs = []
    for entry in sorted(os.listdir(RUNS_DIR)):
        rdir = os.path.join(RUNS_DIR, entry)
        if os.path.isfile(os.path.join(rdir, "provenance.json")):
            all_runs.append(aggregate_run(rdir))
    all_runs.sort(key=_run_sort_key)
    history = []
    for path in sorted((Path(REPO_ROOT) / "statistics").glob("*.jsonl")):
        history.extend(json.loads(line) for line in path.read_text().splitlines())
    os.makedirs(DOCS_DIR, exist_ok=True)
    with open(os.path.join(DOCS_DIR, "data.json"), "w") as f:
        json.dump({"runs": all_runs, "history": history}, f, separators=(",", ":"))
    build_dashboard(Path(DOCS_DIR))
    print(f"Aggregated {len(all_runs)} run(s) into docs/data.json")
    if "--svg" in sys.argv and all_runs:
        assets_dir = os.path.join(DOCS_DIR, "assets")
        render_svgs(all_runs[-1], assets_dir)
        print(f"Generated SVG charts in {assets_dir}")


if __name__ == "__main__":
    main()
