import base64
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HELPER = (Path(__file__).resolve().parents[1] / "src-tauri/src/paired/count_untracked.py").read_text()


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
        self.git("init", "--quiet")
        self.git("config", "user.name", "Snapshot Test")
        self.git("config", "user.email", "test@example.invalid")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env)

    def run_helper(self, *args, cap=2 * 1024 * 1024, prelude=""):
        return subprocess.run(
            [sys.executable, "-I", "-B", "-c", prelude + HELPER, str(cap),
             ":(exclude,icase,glob)**/.codex-attachments",
             ":(exclude,icase,glob)**/.codex-attachments/**", *args],
            cwd=self.repo,
            capture_output=True,
            env=self.env,
        )

    def snapshot(self, previous=""):
        result = self.run_helper(previous)
        self.assertEqual(result.returncode, 0, result.stderr)
        if result.stdout == b"same":
            return "same"
        data = result.stdout
        if data.startswith(b"gzip:"):
            data = gzip.decompress(base64.b64decode(data[5:]))
        fingerprint, status, staged, work, counts = json.loads(data)
        self.assertRegex(fingerprint, r"^[0-9a-f]{64}$")
        paths = [row[3:] for row in status.split("\0") if row.startswith("?? ")]
        self.assertEqual(len(paths), len(counts))
        return fingerprint, status, staged, work, dict(zip(paths, counts))

    def test_private_attachments_are_excluded_from_untracked_status_and_counts(self):
        private = self.repo / "nested/.codex-attachments"
        private.mkdir(parents=True)
        tracked = private / "tracked.txt"
        tracked.write_text("staged\n")
        self.git("add", "nested/.codex-attachments/tracked.txt")
        tracked.write_text("staged\ntracked edit\n")
        hidden = private / "hidden.txt"
        hidden.write_text("private content\n")
        (self.repo / "ordinary.txt").write_text("ordinary\n")

        fingerprint, status, staged, work, counts = self.snapshot()
        self.assertNotIn("hidden.txt", status)
        self.assertIn("AM nested/.codex-attachments/tracked.txt\0", status)
        self.assertIn("1\t0\tnested/.codex-attachments/tracked.txt\0", staged)
        self.assertIn("1\t0\tnested/.codex-attachments/tracked.txt\0", work)
        self.assertEqual(counts, {"ordinary.txt": 1})
        self.assertEqual(self.run_helper().stdout, b"1\t0\tordinary.txt\0")
        hidden.write_text("updated private content\n")
        self.assertEqual(self.snapshot(fingerprint), "same")

    def test_same_counts_new_patch(self):
        path = self.repo / "file"
        path.write_text("base\n")
        self.git("add", "file")
        self.git("commit", "-qm", "base")
        for staged in (False, True):
            path.write_text("left\n")
            if staged:
                self.git("add", "file")
            before = self.snapshot()
            path.write_text("next\n")
            if staged:
                self.git("add", "file")
            after = self.snapshot(before[0])
            self.assertNotEqual(after, "same")
            self.assertEqual(after[1:], before[1:])
            self.assertEqual(self.snapshot(after[0]), "same")

    def test_matches_git_and_skips_unchanged(self):
        tracked = self.repo / "tracked"
        tracked.write_text("base\n")
        self.git("add", "--", "tracked")
        self.git("commit", "--quiet", "-m", "base")
        tracked.write_text("base\nstaged\n")
        self.git("add", "--", "tracked")
        tracked.write_text("base\nstaged\nwork\n")
        odd = "-odd é\t\nname"
        (self.repo / odd).write_text("one\ntwo")
        (self.repo / "binary").write_bytes(b"a\0b")
        (self.repo / "symlink").symlink_to("missing\ntarget")
        self.git("init", "--quiet", "nested")
        (self.repo / "nested" / "file").write_text("nested\n")
        index = (self.repo / ".git/index").read_bytes()

        fingerprint, status, staged, work, counts = self.snapshot()
        self.assertIn("\0MM tracked\0", status)
        self.assertEqual(staged, "1\t0\ttracked\0")
        self.assertEqual(work, "1\t0\ttracked\0")
        self.assertEqual(counts, {odd: 2, "binary": -1, "nested/": 0, "symlink": 2})
        self.assertEqual(self.snapshot(fingerprint), "same")
        self.assertEqual((self.repo / ".git/index").read_bytes(), index)

        tracked.write_text("base\nstaged\nwork\nmore\n")
        updated, _, _, work, _ = self.snapshot(fingerprint)
        self.assertNotEqual(updated, fingerprint)
        self.assertEqual(work, "2\t0\ttracked\0")

    def test_rechecks_when_metadata_attributes_or_config_change(self):
        path = self.repo / "file"
        path.write_text("a\nb\n")
        fingerprint, _, _, _, counts = self.snapshot()
        self.assertEqual(counts, {"file": 2})
        before = path.stat()
        path.write_text("abcd")
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        updated, _, _, _, counts = self.snapshot(fingerprint)
        self.assertEqual(counts, {"file": 1})

        (self.repo / ".git/info/attributes").write_text("file diff=custom\n")
        self.git("config", "diff.custom.binary", "true")
        fingerprint, _, _, _, counts = self.snapshot(updated)
        self.assertEqual(counts, {"file": -1})
        self.git("config", "diff.custom.binary", "false")
        _, _, _, _, counts = self.snapshot(fingerprint)
        self.assertEqual(counts, {"file": 1})

    def test_unchanged_refresh_does_not_open_untracked_content(self):
        (self.repo / "file").write_text("a\nb\n")
        fingerprint, _, _, _, _ = self.snapshot()
        deny_file_read = """
import sys

def deny_open(event, args):
    if event == "open" and args[0] == b"file":
        raise OSError("Unexpected untracked file read")

sys.addaudithook(deny_open)
"""
        fresh = self.run_helper("", prelude=deny_file_read)
        self.assertNotEqual(fresh.returncode, 0)
        self.assertIn(b"Unexpected untracked file read", fresh.stderr)
        unchanged = self.run_helper(fingerprint, prelude=deny_file_read)
        self.assertEqual(unchanged.returncode, 0, unchanged.stderr)
        self.assertEqual(unchanged.stdout, b"same")

    def test_filter_can_change_count_without_changing_metadata(self):
        (self.repo / "file").write_text("a\nb\n")
        (self.repo / ".git/info/attributes").write_text("file filter=custom\n")
        (self.repo / ".git/filter-input").write_text("a\n")
        self.git("config", "filter.custom.clean", "cat .git/filter-input")
        fingerprint, _, _, _, counts = self.snapshot()
        self.assertEqual(counts, {"file": 1})
        self.assertEqual(self.snapshot(fingerprint), "same")
        (self.repo / ".git/filter-input").write_text("a\nb\nc\n")
        _, _, _, _, counts = self.snapshot(fingerprint)
        self.assertEqual(counts, {"file": 3})

    def test_packs_large_output_and_enforces_cap(self):
        for index in range(250):
            (self.repo / f"file-{index:04d}-with-a-long-name").touch()
        result = self.run_helper("")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.startswith(b"gzip:"))
        _, _, _, _, counts = self.snapshot()
        self.assertEqual(len(counts), 250)
        self.assertEqual(set(counts.values()), {0})
        result = self.run_helper("", cap=512)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"preview limit", result.stderr)

    def test_stage_all_keeps_long_paths_once_and_reuses_counts(self):
        for index in range(250):
            (self.repo / f"long-filename-{index:04d}-with-enough-characters.txt").write_text("line")
        self.assertEqual(self.run_helper("", cap=18000).returncode, 0)
        self.git("add", "-A")
        result = self.run_helper("", cap=18000)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.startswith(b"gzip:"))
        digest, status, staged, _, _ = json.loads(gzip.decompress(base64.b64decode(result.stdout[5:])))
        self.assertEqual(status.count("\0A  "), 250)
        self.assertEqual(staged, [[1, 0]] * 250)
        self.assertEqual(self.run_helper(digest, cap=18000).stdout, b"same")
        # Even a limit that fits only the porcelain data must preserve all paths.
        raw = self.run_helper("", cap=13000)
        self.assertEqual(gzip.decompress(base64.b64decode(raw.stdout[5:])), status.encode())

    def test_legacy_mode_still_emits_numstat(self):
        (self.repo / "file").write_text("a\nb")
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"2\t0\tfile\0")


if __name__ == "__main__":
    unittest.main()
