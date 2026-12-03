"""Bound every retained release artifact before the pinned upload action runs.

The cap includes all payload files and a conservative ZIP envelope reserve.
No artifacts are removed or truncated to fit; an oversize artifact fails closed.
"""
import argparse
import json
import os
from pathlib import Path
import stat

MIB = 1024**2
LIMITS = {'cpu': 4096 * MIB, 'pages': 32 * MIB, 'browser': 256 * MIB,
          'sampled': 128 * MIB, 'receipt': 2 * MIB}
MAX_FILES = 10000
MAX_PATH_BYTES = 1024


def inspect(root, kind, allow_missing=False):
    root = Path(root)
    if not root.exists() and not root.is_symlink():
        if allow_missing:
            return {'upload': False, 'files': 0, 'payload_bytes': 0, 'archive_bound_bytes': 0, 'limit_bytes': LIMITS[kind]}
        raise ValueError('required artifact is missing')
    count = total = 0
    pending = [(root, root.name)]
    while pending:
        target, name = pending.pop()
        mode = target.lstat().st_mode
        if stat.S_ISLNK(mode):
            raise ValueError('artifact symlinks are forbidden')
        if len(name.encode('utf-8')) > MAX_PATH_BYTES:
            raise ValueError('artifact path exceeds its bound')
        if stat.S_ISDIR(mode):
            pending.extend((child, name + '/' + child.name) for child in target.iterdir())
            if len(pending) + count > MAX_FILES:
                raise ValueError('artifact entry count exceeds its bound')
            continue
        if not stat.S_ISREG(mode):
            raise ValueError('artifact contains a nonregular entry')
        count += 1
        total += target.stat().st_size
        # Pinned upload-artifact uses compression-level 0. Reserve 1% for stored
        # DEFLATE blocks, 4 KiB/file for ZIP names/headers, and 64 KiB for ZIP64.
        bound = total + (total + 99) // 100 + count * 4096 + 65536
        if count > MAX_FILES or bound > LIMITS[kind]:
            raise ValueError('artifact exceeds the pre-upload byte limit')
    if not count and not allow_missing:
        raise ValueError('required artifact is empty')
    return {'upload': bool(count), 'files': count, 'payload_bytes': total,
            'archive_bound_bytes': total + (total + 99) // 100 + count * 4096 + 65536 if count else 0,
            'limit_bytes': LIMITS[kind]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=LIMITS)
    parser.add_argument('path')
    parser.add_argument('--allow-missing', action='store_true')
    args = parser.parse_args()
    result = inspect(args.path, args.kind, args.allow_missing)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            output.write('upload=' + str(result['upload']).lower() + '\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
