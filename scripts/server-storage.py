#!/usr/bin/env python3
"""Deployment disk guard. Only expired, application-named full backups are eligible."""
import argparse
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys

PRE = re.compile(r'^pre-[0-9a-f]{40}-[1-9][0-9]*\.tar$')
DAILY = re.compile(r'^LOONGJUMP-(\d{4}-\d{2}-\d{2})\.tar$')
DAY = 86400


def disk(path):
    d = shutil.disk_usage(path)
    return dict(total=d.total, used=d.used, available=d.free, usedPercent=round(d.used * 100 / d.total, 2))


def identity(s):
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_nlink)


def inventory(directory):
    result = []
    for path in directory.iterdir():
        s = path.lstat()
        if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
            continue
        match = DAILY.fullmatch(path.name)
        kind, date = ('pre', None) if PRE.fullmatch(path.name) else ('daily', None)
        if kind == 'daily':
            if not match:
                continue
            try:
                date = dt.date.fromisoformat(match[1])
            except ValueError:
                continue
        result.append(dict(name=path.name, kind=kind, date=date, size=s.st_size,
                           modified=s.st_mtime, identity=identity(s)))
    return sorted(result, key=lambda r: (r['modified'], r['name']), reverse=True)


def protected_names(records, now):
    today = dt.datetime.fromtimestamp(now, dt.timezone.utc).date()
    # Match the application's existing 7-day / 12-month retention, plus recovery floors.
    month_index = today.year * 12 + today.month - 1 - 12
    month_cut = dt.date(month_index // 12, month_index % 12 + 1, 1)
    keep = {r['name'] for r in records[:2]}
    keep.update(r['name'] for r in [r for r in records if r['kind'] == 'pre'][:2])
    for r in records:
        if r['kind'] == 'daily' and (r['modified'] >= now - 7 * DAY or
                r['date'] >= today - dt.timedelta(days=7) or
                r['date'].day == 1 and r['date'] >= month_cut):
            keep.add(r['name'])
    return keep


def verify_retained(root, records):
    """Verify full checksums using the running application's own backup reader."""
    def command(args):
        p = subprocess.run(args, cwd=root, capture_output=True, text=True, timeout=300)
        if p.returncode:
            raise RuntimeError('Backup verification command failed; no backups deleted')
        return p.stdout.strip()
    container = command(['docker', 'compose', 'ps', '-q', 'app'])
    if not re.fullmatch(r'[0-9a-f]{12,64}', container):
        raise RuntimeError('Expected one running application container')
    mounts = json.loads(command(['docker', 'inspect', '--format', '{{json .Mounts}}', container]))
    if not any(m.get('Destination') == '/backups' and m.get('Type') == 'bind' and
               Path(m.get('Source', '')).resolve() == root / 'backups' for m in mounts):
        raise RuntimeError('Backup mount does not match this application; cleanup stopped')
    code = "import {verifyArchive} from './server/backup.mjs'; await verifyArchive(process.argv[1]);"
    for r in records:
        command(['docker', 'exec', container, 'node', '--input-type=module', '-e', code, '/backups/' + r['name']])


def cleanup(root, *, threshold=60, apply=False, reserve_bytes=0, backup_room=False,
            now=None, usage=disk, verify=verify_retained):
    now = dt.datetime.now(dt.timezone.utc).timestamp() if now is None else now
    root = Path(root).absolute()
    directory = root / 'backups'
    if root.resolve() != root or directory.resolve() != directory or not directory.is_dir():
        raise RuntimeError('Expected a real application root and backup directory, without symlinks')
    if not 1 <= threshold <= 95 or reserve_bytes < 0:
        raise ValueError('Invalid disk threshold or reserve')
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    lock = None
    try:
        if apply:
            lock = os.open('.storage-cleanup.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            if os.fstat(lock).st_nlink != 1 or not stat.S_ISREG(os.fstat(lock).st_mode):
                raise RuntimeError('Invalid cleanup lock')
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        records = inventory(directory)
        keep = protected_names(records, now)
        candidates = sorted((r for r in records if r['name'] not in keep), key=lambda r: (r['modified'], r['name']))
        backup_need = int(max((r['size'] for r in records), default=0) * 1.25) + 512 * 1024 ** 2 if backup_room else 0
        same_disk = root.stat().st_dev == directory.stat().st_dev
        required_root = reserve_bytes + (backup_need if same_disk else 0)
        before = dict(application=usage(root), backups=usage(directory))
        report = dict(thresholdPercent=threshold, mode='apply' if apply else 'dry-run', before=before,
                      recognizedBackups=len(records), retainedBackups=len(keep), eligibleBackups=len(candidates),
                      requiredApplicationFreeBytes=required_root, requiredBackupFreeBytes=backup_need,
                      removed=[], reclaimedBytes=0, planned=[])
        pressured = lambda d: d['application']['usedPercent'] > threshold or d['backups']['usedPercent'] > threshold
        # Only backups on a pressured filesystem can relieve that pressure.
        if before['backups']['usedPercent'] > threshold and candidates:
            recovery = records[:2]
            if len(recovery) < 2:
                raise RuntimeError('Need at least two retained full backups before cleanup')
            if apply:
                verify(root, recovery)
            for r in candidates:
                current = dict(application=usage(root), backups=usage(directory))
                if current['backups']['usedPercent'] <= threshold:
                    break
                if not apply:
                    report['planned'].append(r['name'])
                    continue
                # Recheck both recovery files and deletion target after verification and before every unlink.
                for entry in [*recovery, r]:
                    s = os.stat(entry['name'], dir_fd=fd, follow_symlinks=False)
                    if not stat.S_ISREG(s.st_mode) or identity(s) != entry['identity']:
                        raise RuntimeError('Backup changed during cleanup; stopped without deleting this candidate')
                os.unlink(r['name'], dir_fd=fd)
                report['removed'].append(r['name'])
                report['reclaimedBytes'] += r['size']
                print(json.dumps({'deletedBackup':r['name'], 'bytes':r['size']}), file=sys.stderr, flush=True)
        report['after'] = dict(application=usage(root), backups=usage(directory))
        report['aboveThreshold'] = pressured(report['after'])
        report['enoughSpace'] = (report['after']['application']['available'] >= required_root and
                                 report['after']['backups']['available'] >= backup_need)
        if report['aboveThreshold']:
            report['warning'] = 'Usage remains above target. Protected backups and all non-backup data were retained.'
        if not report['enoughSpace']:
            report['error'] = 'Insufficient free space for upload, image extraction and a new backup; stop before upload.'
        return report
    finally:
        if lock is not None:
            os.close(lock)
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default='/root/loong-jump-v17')
    parser.add_argument('--threshold', type=int, default=60)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--reserve-bytes', type=int, default=0)
    parser.add_argument('--backup-room', action='store_true')
    parser.add_argument('--image-bytes', type=int, default=0)
    args = parser.parse_args()
    observed = {}
    try:
        if args.image_bytes < 0:
            raise ValueError('Invalid image size')
        observed['server'] = disk('/')
        docker_info = subprocess.run(['docker', 'info', '--format', '{{.DockerRootDir}}'], capture_output=True, text=True, timeout=30)
        if docker_info.returncode or not Path(docker_info.stdout.strip()).is_absolute():
            raise RuntimeError('Cannot inspect Docker storage; disk check stopped')
        docker_path = docker_info.stdout.strip()
        observed['docker'] = disk(docker_path)
        report = cleanup(args.root, threshold=args.threshold, apply=args.apply,
                         reserve_bytes=args.reserve_bytes, backup_room=args.backup_room)
        report['docker'] = disk(docker_path)
        report['server'] = disk('/')
        if report['docker']['available'] < args.image_bytes * 2:
            report['enoughSpace'] = False
            report['error'] = 'Insufficient Docker storage for the new image; stop before upload.'
        if report['docker']['usedPercent'] > args.threshold or report['server']['usedPercent'] > args.threshold:
            report['aboveThreshold'] = True
            report['warning'] = 'Server or Docker storage remains above target. Non-backup data was not deleted.'
        print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
        if report['aboveThreshold']:
            print(f'::warning::Server disk usage remains above {args.threshold}%; recovery backups and non-backup data were retained.', file=sys.stderr)
        sys.exit(0 if report['enoughSpace'] else 2)
    except Exception as exc:
        print(json.dumps({'error':str(exc), 'cleanupStopped':True, **observed}), flush=True)
        sys.exit(1)
