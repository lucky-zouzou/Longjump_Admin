import datetime as dt
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import json

spec = importlib.util.spec_from_file_location('storage', Path(__file__).resolve().parents[1] / 'scripts/server-storage.py')
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)
NOW = dt.datetime(2026, 12, 4, tzinfo=dt.timezone.utc).timestamp()


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.backups = self.root / 'backups'
        self.backups.mkdir()
        self.verified = []

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, name, age=0):
        path = self.backups / name
        path.write_bytes(b'BACKUP TEST ONLY')
        os.utime(path, (NOW - age * 86400, NOW - age * 86400))
        return path

    def pre(self, n, age=0):
        return self.put('pre-' + format(n, '040x') + '-1.tar', age)

    def usage(self, percent):
        return lambda path: dict(total=100000, used=percent * 1000, available=(100-percent) * 1000, usedPercent=percent)

    def verify(self, root, records):
        self.verified.extend(r['name'] for r in records)

    def run_cleanup(self, **kwargs):
        return storage.cleanup(self.root, now=NOW, usage=self.usage(61), verify=self.verify, **kwargs)

    def test_at_sixty_does_not_delete_or_verify(self):
        for i in range(5): self.pre(i, i)
        r = storage.cleanup(self.root, now=NOW, apply=True, usage=self.usage(60), verify=self.verify)
        self.assertEqual(r['removed'], [])
        self.assertEqual(self.verified, [])

    def test_oldest_first_and_stops_at_target_preserving_two_recovery_points(self):
        paths = [self.pre(i, i) for i in range(5)]
        def usage(path):
            remaining = sum(p.exists() for p in paths)
            return self.usage(58 + remaining)(path)
        r = storage.cleanup(self.root, now=NOW, apply=True, usage=usage, verify=self.verify)
        self.assertEqual(r['removed'], [p.name for p in reversed(paths[2:])])
        self.assertEqual(self.verified, [p.name for p in paths[:2]])
        self.assertEqual(r['after']['backups']['usedPercent'], 60)
        self.assertTrue(all(p.exists() for p in paths[:2]))

    def test_daily_week_and_monthly_retention(self):
        self.pre(1); self.pre(2, 1)
        keep = [self.put('LOONGJUMP-2026-12-03.tar', 1), self.put('LOONGJUMP-2026-11-01.tar', 33)]
        old = [self.put('LOONGJUMP-2026-11-20.tar', 14), self.put('LOONGJUMP-2025-11-01.tar', 398)]
        r = self.run_cleanup(apply=True)
        self.assertEqual(set(r['removed']), {p.name for p in old})
        self.assertTrue(all(p.exists() for p in keep))
        self.assertTrue(r['aboveThreshold'])

    def test_unrecognized_partial_symlink_hardlink_and_business_files_untouched(self):
        self.pre(1); self.pre(2, 1); self.pre(3, 2)
        unknown = [self.put('manual.tar', 100), self.put('pre-'+'a'*40+'-1.tar.partial',100), self.put('LOONGJUMP-2026-99-99.tar',100)]
        data = self.root / 'business.sqlite'; data.write_bytes(b'DO NOT TOUCH')
        link = self.backups / ('pre-'+'b'*40+'-1.tar'); link.symlink_to(data)
        hard = self.backups / ('pre-'+'c'*40+'-1.tar'); os.link(data, hard)
        r = self.run_cleanup(apply=True)
        self.assertEqual(len(r['removed']), 1)
        self.assertTrue(all(p.exists() for p in unknown + [link, hard, data]))
        self.assertEqual(data.read_bytes(), b'DO NOT TOUCH')

    def test_invalid_recovery_package_prevents_all_deletions(self):
        paths = [self.pre(i, i) for i in range(4)]
        def verify(*args): raise RuntimeError('checksum mismatch')
        with self.assertRaisesRegex(RuntimeError, 'checksum'):
            storage.cleanup(self.root, now=NOW, apply=True, usage=self.usage(70), verify=verify)
        self.assertTrue(all(p.exists() for p in paths))

    def test_changed_recovery_or_candidate_is_not_deleted(self):
        for mutate_index in [0, 3]:
            paths = [self.pre(i, i) for i in range(4)]
            def verify(*args): paths[mutate_index].write_bytes(b'CHANGED')
            with self.assertRaisesRegex(RuntimeError, 'changed'):
                storage.cleanup(self.root, now=NOW, apply=True, usage=self.usage(70), verify=verify)
            self.assertTrue(all(p.exists() for p in paths))

    def test_dry_run_only_reports_plan(self):
        paths = [self.pre(i, i) for i in range(4)]
        r = self.run_cleanup()
        self.assertEqual(r['removed'], [])
        self.assertEqual(r['planned'], [p.name for p in reversed(paths[2:])])
        self.assertEqual(self.verified, [])
        self.assertTrue(all(p.exists() for p in paths))

    def test_insufficient_headroom_blocks_upload_without_deleting_recovery_floor(self):
        paths = [self.pre(i, i) for i in range(2)]
        r = self.run_cleanup(apply=True, reserve_bytes=50000, backup_room=True)
        self.assertFalse(r['enoughSpace'])
        self.assertIn('stop before upload', r['error'])
        self.assertEqual(r['removed'], [])
        self.assertTrue(all(p.exists() for p in paths))

    def test_directory_symlink_and_concurrent_cleanup_refused(self):
        import fcntl
        lock = open(self.backups / '.storage-cleanup.lock', 'w')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError): self.run_cleanup(apply=True)
        finally: lock.close()
        self.backups.rename(self.root / 'real-backups')
        self.backups.symlink_to(self.root / 'real-backups', target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'symlinks'): self.run_cleanup(apply=True)

    def test_retention_floor_also_covers_daily_only_installations(self):
        paths = [self.put('LOONGJUMP-2026-10-0'+str(i)+'.tar', 60-i) for i in [2, 3, 4]]
        r = self.run_cleanup(apply=True)
        self.assertEqual(r['removed'], [paths[0].name])
        self.assertTrue(all(p.exists() for p in paths[1:]))

    def test_recovery_verifier_checks_mount_and_each_archive(self):
        records = [{'name': self.pre(i, i).name} for i in range(2)]
        container = 'a' * 64
        replies = [container, json.dumps([{'Type': 'bind', 'Destination': '/backups', 'Source': str(self.backups)}]), '', '']
        with patch.object(storage.subprocess, 'run', side_effect=[SimpleNamespace(returncode=0, stdout=s) for s in replies]) as run:
            storage.verify_retained(self.root, records)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands[0], ['docker', 'compose', 'ps', '-q', 'app'])
        self.assertEqual([cmd[-1] for cmd in commands[2:]], ['/backups/' + r['name'] for r in records])
        for cmd in commands[2:]:
            self.assertEqual(cmd[:4], ['docker', 'exec', container, 'node'])
            self.assertIn('await verifyArchive(process.argv[1])', cmd[-2])

    def test_recovery_verifier_refuses_other_backup_mount_before_reading_archives(self):
        replies = ['a' * 64, json.dumps([{'Type': 'bind', 'Destination': '/backups', 'Source': str(self.root / 'other-project')}])]
        with patch.object(storage.subprocess, 'run', side_effect=[SimpleNamespace(returncode=0, stdout=s) for s in replies]) as run:
            with self.assertRaisesRegex(RuntimeError, 'mount does not match'):
                storage.verify_retained(self.root, [{'name': self.pre(1).name}])
            self.assertEqual(run.call_count, 2)


if __name__ == '__main__': unittest.main()
