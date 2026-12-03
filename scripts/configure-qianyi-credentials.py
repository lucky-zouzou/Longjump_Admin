"""Install Qianyi credentials from stdin; never print keys or place them in argv."""
import json
import os
import re
import sys
import tempfile
from pathlib import Path


def configure(root, value):
    try:
        data = json.loads(value)
        app_id = data['appId'].strip()
        secret = data['appSecret'].strip()
        base = data.get('baseUrl', 'https://www.qianyierp.com')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', app_id):
            raise ValueError()
        if not secret or len(secret) > 4096 or any(ord(c) < 32 for c in secret):
            raise ValueError()
        if base not in ('https://www.qianyierp.com', 'https://asia.qianyierp.com'):
            raise ValueError()
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError('Invalid Qianyi credentials') from None
    folder = Path(root) / 'secrets' / 'qianyi'
    target = folder / 'credentials.json'
    if folder.is_symlink() or folder.parent.is_symlink() or target.is_symlink():
        raise ValueError('Invalid private credential path')
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder.chmod(0o700)
    with tempfile.NamedTemporaryFile(mode='w', dir=folder, delete=False) as handle:
        temp = Path(handle.name)
        try:
            json.dump({'appId': app_id, 'appSecret': secret, 'baseUrl': base}, handle)
            handle.flush()
            os.fsync(handle.fileno())
            os.fchmod(handle.fileno(), 0o600)
            # Official node image runs as UID 1000. Parent remains root-only on host.
            if os.geteuid() == 0:
                os.fchown(handle.fileno(), 1000, 1000)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        configure(Path.cwd(), sys.stdin.read(16385))
    except Exception:
        print('Qianyi credential installation failed; check private input and destination.', file=sys.stderr)
        sys.exit(1)
