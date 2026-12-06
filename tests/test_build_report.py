import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
import build_report


def sample_report(engine, width, height, latency_s, requested_hz=None, interval_s=None):
    step = interval_s if interval_s is not None else latency_s
    samples = []
    t = 0.0
    for i in range(4):
        t += step
        samples.append({
            "encode_seconds": latency_s * 0.1,
            "submit_seconds": latency_s * 0.2,
            "gpu_seconds": None if engine.endswith("-cpu") else latency_s * 0.7,
            "latency_seconds": latency_s,
            "completed_seconds": t,
            "completion_interval_seconds": None if i == 0 else step,
        })
    report = {
        "engine": engine,
        "scene": "chart",
        "width": width,
        "height": height,
        "samples": samples,
        "energy": {"joules_per_frame": 0.002},
        "memory": {"steady": {"process": {"phys_footprint_bytes": {"measured": 64 * 1024 * 1024}}}},
    }
    if requested_hz is not None:
        report["pacing"] = {
            "requested_hz": requested_hz,
            "achieved_hz": min(requested_hz, 1.0 / step),
            "missed_deadlines": 0,
            "window_seconds": step * len(samples),
        }
    return report


class BuildReportTests(unittest.TestCase):
    def test_parse_measure_json_computes_unpaced_achieved_hz_and_resolution(self):
        with tempfile.TemporaryDirectory() as directory:
            unpaced_path = Path(directory) / "unpaced.json"
            unpaced_path.write_text(json.dumps(sample_report("cherenkov-cpu", 2752, 2064, 0.005)))
            parsed = build_report.parse_measure_json(unpaced_path)
            self.assertEqual(parsed["width"], 2752)
            self.assertEqual(parsed["height"], 2064)
            self.assertIsNone(parsed["requested_hz"])
            self.assertAlmostEqual(parsed["achieved_hz"], 200.0, places=3)

            paced_path = Path(directory) / "paced.json"
            paced_path.write_text(json.dumps(sample_report("cherenkov-cpu", 2752, 2064, 0.005, requested_hz=60.0, interval_s=1.0 / 60.0)))
            paced = build_report.parse_measure_json(paced_path)
            self.assertEqual(paced["requested_hz"], 60.0)
            self.assertAlmostEqual(paced["achieved_hz"], 60.0, places=3)

    def test_aggregate_run_supports_four_mode_native_layout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "provenance.json").write_text(json.dumps({"run_id": "test-4mode"}))
            for mode_dir, engines, hz in (
                ("gpu-paced", build_report.IPAD_GPU_ENGINES, 120.0),
                ("gpu-unpaced", build_report.IPAD_GPU_ENGINES, None),
                ("cpu-paced", build_report.CPU_ENGINES, 60.0),
                ("cpu-unpaced", build_report.CPU_ENGINES, None),
            ):
                for r in range(3):
                    for sc in build_report.SCENES:
                        for eng in engines:
                            path = root / "ipad-pro-m4" / mode_dir / f"r{r}" / f"{sc}-{eng}" / "measure.json"
                            path.parent.mkdir(parents=True, exist_ok=True)
                            lat = 0.002 if not eng.endswith("-cpu") else 0.008
                            interval = (1.0 / hz) if hz else lat
                            path.write_text(json.dumps(sample_report(eng, 2752, 2064, lat, requested_hz=hz, interval_s=interval)))

            for prefix, engines, hz in (
                ("gpu-paced", build_report.PIXEL_GPU_ENGINES, 120.0),
                ("gpu-unpaced", build_report.PIXEL_GPU_ENGINES, None),
                ("cpu-paced", build_report.CPU_ENGINES, 60.0),
                ("cpu-unpaced", build_report.CPU_ENGINES, None),
            ):
                for r in range(3):
                    for sc in build_report.SCENES:
                        for eng in engines:
                            path = root / "pixel-9-pro" / f"{prefix}_r{r}_{sc}_{eng}.json"
                            path.parent.mkdir(parents=True, exist_ok=True)
                            lat = 0.004 if not eng.endswith("-cpu") else 0.012
                            interval = (1.0 / hz) if hz else lat
                            path.write_text(json.dumps(sample_report(eng, 960, 2142, lat, requested_hz=hz, interval_s=interval)))

            agg = build_report.aggregate_run(str(root))
            for dev, expected_res in (("ipad-pro-m4", (2752, 2064)), ("pixel-9-pro", (960, 2142))):
                modes = agg["devices"][dev]["modes"]
                self.assertEqual(set(modes.keys()), {"paced", "unpaced"})
                self.assertEqual(set(modes["paced"].keys()), {"gpu", "cpu"})
                self.assertEqual(set(modes["unpaced"].keys()), {"gpu", "cpu"})
                gpu_u = modes["unpaced"]["gpu"]["chart"]["cherenkov"]
                cpu_u = modes["unpaced"]["cpu"]["chart"]["cherenkov-cpu"]
                gpu_p = modes["paced"]["gpu"]["chart"]["cherenkov"]
                cpu_p = modes["paced"]["cpu"]["chart"]["cherenkov-cpu"]
                self.assertEqual((gpu_u["width"], gpu_u["height"]), expected_res)
                self.assertEqual((cpu_u["width"], cpu_u["height"]), expected_res)
                self.assertIsNone(gpu_u["requested_hz"])
                self.assertIsNone(cpu_u["requested_hz"])
                self.assertEqual(gpu_p["requested_hz"], 120.0)
                self.assertEqual(cpu_p["requested_hz"], 60.0)
                self.assertGreater(gpu_u["achieved_hz"], 100.0)
                self.assertGreater(cpu_u["achieved_hz"], 50.0)
                # Backward-compatible top-level keys remain present
                self.assertIn("gpu", agg["devices"][dev])
                self.assertIn("cpu", agg["devices"][dev])


if __name__ == "__main__":
    unittest.main()
