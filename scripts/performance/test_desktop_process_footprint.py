import unittest
from desktop_process_footprint import classify, add_interval, summarize, verify, write_json, sha, FILES
import tempfile
from pathlib import Path


class FootprintTests(unittest.TestCase):
    def test_attribution(self):
        bundle = "/Applications/AgentSam.app"
        rows = {
            10: dict(ppid=1, exe=bundle + "/Contents/MacOS/agentsam-desktop-shell"),
            11: dict(ppid=10, exe=bundle + "/Contents/MacOS/agentsam-swift-island"),
            12: dict(ppid=1, exe="/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent"),
            13: dict(ppid=1, exe="/System/Library/Frameworks/WebKit.framework/XPCServices/com.apple.WebKit.WebContent"),
            14: dict(ppid=1, exe="/home/example/.local/bin/agentsamd"),
            15: dict(ppid=14, exe="/usr/bin/node"),
            16: dict(ppid=1, exe="/usr/bin/node"),
            17: dict(ppid=10, exe="/usr/bin/python3"),
            18: dict(ppid=17, exe="/usr/bin/ps"),
        }
        selected = classify(rows, 10, bundle, {14: "daemon"}, {12: 10, 13: 99}, [17])
        self.assertEqual(set(selected), {10, 11, 12, 14, 15})
        self.assertEqual(selected[12][1], "webkit")
        self.assertEqual(selected[14][1], "daemon")

    def test_deltas_and_pid_reuse(self):
        def record(pid, start, cpu, disk=0):
            return dict(pid=pid, role="desktop", rss_bytes=10,
                        counters=dict(start_abstime=start, cpu_ns=cpu, physical_footprint_bytes=20,
                                      disk_read_bytes=disk, disk_write_bytes=0))
        a = add_interval(dict(elapsed_seconds=0, processes=[record(1, 5, 10), record(2, 1, 10)],
                              unassigned_same_user_webkit_count=0), None)
        b = add_interval(dict(elapsed_seconds=1, processes=[record(1, 5, 500000010, 9),
                                                            record(2, 2, 900000000)],
                              unassigned_same_user_webkit_count=1), a)
        self.assertEqual(b["totals"]["cpu_percent_one_core"], 50)
        self.assertEqual(b["totals"]["matched_process_count"], 1)
        self.assertEqual(b["totals"]["disk_read_delta_bytes"], 9)
        self.assertFalse(b["totals"]["complete_interval"])
        self.assertEqual(summarize([a, b], "completed", 1)["peak_physical_footprint_sum_bytes"], 40)

    def test_missing_counters_are_not_zero(self):
        p = dict(pid=1, role="desktop", rss_bytes=10, counters=None)
        s = add_interval(dict(elapsed_seconds=0, processes=[p], unassigned_same_user_webkit_count=0), None)
        self.assertIsNone(s["totals"]["physical_footprint_sum_bytes"])
        self.assertIsNone(s["totals"]["cpu_percent_one_core"])

    def test_evidence_integrity(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            for name in FILES:
                (d / name).write_text("test")
            write_json(d / "evidence.json", dict(schema="agentsam.local.diagnostic.evidence.v1",
                       authority="local_unverified", artifacts=[dict(path=n, sha256=sha(d/n),
                       byte_size=(d/n).stat().st_size) for n in FILES]))
            self.assertEqual(verify(d), 0)
            (d / FILES[0]).write_text("tampered")
            with self.assertRaises(ValueError):
                verify(d)


if __name__ == "__main__":
    unittest.main()
