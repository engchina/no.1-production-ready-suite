"""反復検査の測定対象と増加の判定を、実際の負荷をかけずに確認する。"""

from __future__ import annotations

import os
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

from scripts.http_integration.soak import Snapshot, Usage, measure, verify


class SoakTest(unittest.TestCase):
    baseline = Usage(11, 100, 1024, 8, 2, 3)

    def test_resource_limits_are_independent(self) -> None:
        old = self.baseline
        before = Snapshot({"a": old, "b": old}, 1)
        allowed = Usage(11, 100, 1024 + 64 * 1024, 12, 4, 7)
        verify(before, Snapshot({"a": allowed, "b": old}, 0))
        for field in (
            "rss_kib",
            "descriptors",
            "sockets",
            "threads",
            "pid",
            "start_ticks",
        ):
            with self.subTest(field=field):
                increased = replace(allowed, **{field: getattr(allowed, field) + 1})
                with self.assertRaises(AssertionError):
                    verify(before, Snapshot({"a": increased, "b": old}, 1))
        with self.assertRaises(AssertionError):
            verify(before, Snapshot(before.servers, 2))
        with self.assertRaises(AssertionError):
            verify(before, Snapshot({"b": old}, 0))

    @unittest.skipUnless(sys.platform == "linux", "Linux の procfs を使う")
    def test_counts_only_the_isolated_temporary_files(self) -> None:
        with TemporaryDirectory() as work:
            root = Path(work)
            group = SimpleNamespace(dir=root, pids={"server": os.getpid()})
            with self.assertRaises(RuntimeError):
                measure(group)
            nested = root / "tmp" / "sub"
            nested.mkdir(parents=True)
            (root / "control").touch()
            (nested / "file").touch()
            sample = measure(group)
            self.assertEqual(sample.temporary_files, 1)
            self.assertGreater(sample.servers["server"].descriptors, 0)
