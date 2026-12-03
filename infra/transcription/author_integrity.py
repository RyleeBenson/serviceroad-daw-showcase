"""Offline source/dependency and Transformers dynamic-cache integrity guards.

Standard library only. No model, torch, transformers, or hub imports at module
import; no dynamic code is executed by these verification functions.
"""
import ast
import hashlib
import os
from pathlib import Path
import stat
import sys
import tempfile


class IntegrityError(ValueError):
    pass


def digest_file(path):
    data = Path(path).read_bytes()
    return len(data), hashlib.sha256(data).hexdigest()


def fresh_modules_cache(*, parent=None, modules=None, environ=None):
    """Must run before any Transformers import, including a preconfigured cache."""
    modules = sys.modules if modules is None else modules
    environ = os.environ if environ is None else environ
    if any(name == 'transformers' or name.startswith(('transformers.', 'transformers_modules')) for name in modules):
        raise IntegrityError('Transformers or dynamic author modules were already imported; start a fresh process before configuring the private HF_MODULES_CACHE')
    path = Path(tempfile.mkdtemp(prefix='service-road-author-modules-', dir=parent)).resolve()
    if stat.S_IMODE(path.stat().st_mode) != 0o700:
        raise IntegrityError('Fresh dynamic module cache is not private mode 0700')
    environ['HF_MODULES_CACHE'] = str(path)
    return path


def confirm_modules_cache(cache, *, hub_cache, dynamic_cache):
    cache = Path(cache).resolve()
    if Path(hub_cache).resolve() != cache or Path(dynamic_cache).resolve() != cache:
        raise IntegrityError('Transformers captured a different HF_MODULES_CACHE; refusing dynamic model load')
    if cache.is_symlink() or stat.S_IMODE(cache.stat().st_mode) != 0o700:
        raise IntegrityError('Dynamic module cache must remain a private nonsymlink directory')


def verify_source_set(paths, rows):
    """Check every listed byte, then all static relative imports, including lazy ones."""
    roots = [Path(path) for path in paths]
    by_name = {row['name']: row for row in rows}
    if len(by_name) != len(rows):
        raise IntegrityError('Duplicate executable source manifest entry')
    found = {}
    for name, row in by_name.items():
        if Path(name).name != name:
            raise IntegrityError('Source manifest names must be flat filenames')
        path = next((root / name for root in roots if (root / name).is_file()), None)
        if path is None or digest_file(path) != (row['bytes'], row['sha256']):
            raise IntegrityError('Pinned executable source missing or changed: ' + name)
        found[name] = path
    for name, path in found.items():
        if not name.endswith('.py'):
            continue
        for node in ast.walk(ast.parse(path.read_bytes(), filename=str(path))):
            if isinstance(node, ast.ImportFrom) and node.level:
                if node.level != 1 or not node.module or '.' in node.module:
                    raise IntegrityError('Unsupported relative executable dependency in ' + name)
                if node.module + '.py' not in found:
                    raise IntegrityError('Unverified executable dependency ' + node.module + ' imported by ' + name)
    return found


def verify_dynamic_modules(cache, manifests, *, modules=None, required_modules=()):
    """Hash copied and actually imported source paths in the fresh private cache.

    Manifests are {repository, revision, files:[{name,bytes,sha256,url}]} records.
    Nonexecuting package initializers created by Transformers must be empty.
    Every other Python file, copied or executed, must resolve to the exact pinned
    repository/revision namespace. Unknown, alternate-cache and tampered modules
    fail closed. Call after loading and again around lazy inference imports.
    """
    cache = Path(cache).resolve()
    modules = sys.modules if modules is None else modules
    expected = {}
    for manifest in manifests:
        prefix = Path('transformers_modules') / manifest['repository'] / manifest['revision']
        for row in manifest['files']:
            if row['name'].endswith('.py'):
                expected[(prefix / row['name']).as_posix()] = dict(row, repository=manifest['repository'], revision=manifest['revision'])

    def inspect(path):
        path = Path(path)
        try:
            relative = path.resolve().relative_to(cache).as_posix()
        except ValueError as exc:
            raise IntegrityError('Executed dynamic module lies outside the fresh HF_MODULES_CACHE: ' + str(path)) from exc
        if path.is_symlink() or path.resolve() != path.absolute():
            raise IntegrityError('Dynamic executable module path contains a symlink: ' + str(path))
        size, digest = digest_file(path)
        if path.name == '__init__.py' and size == 0:
            return dict(path=str(path.resolve()), relativePath=relative, bytes=size, sha256=digest, packageInitializer=True)
        row = expected.get(relative)
        if row is None or (size, digest) != (row['bytes'], row['sha256']):
            raise IntegrityError('Unexpected or tampered executable dynamic module: ' + relative)
        return dict(path=str(path.resolve()), relativePath=relative, bytes=size, sha256=digest,
                    repository=row['repository'], revision=row['revision'], sourceUrl=row['url'])

    copied = []
    for path in sorted(cache.rglob('*')):
        if path.is_symlink():
            raise IntegrityError('Dynamic module cache contains a symlink')
        if path.is_file() and path.suffix == '.py':
            copied.append(inspect(path))
    executed = []
    for name, module in list(modules.items()):
        if name != 'transformers_modules' and not name.startswith('transformers_modules.'):
            continue
        path = getattr(module, '__file__', None)
        if not path:
            raise IntegrityError('Dynamic module lacks an auditable source path: ' + name)
        record = inspect(path)
        relative = Path(record['relativePath'])
        expected_name = '.'.join(relative.parent.parts if relative.name == '__init__.py' else relative.with_suffix('').parts)
        if name != expected_name:
            raise IntegrityError('Dynamic module namespace differs from its verified repository/revision path: ' + name)
        if not record['path'].endswith('.py'):
            raise IntegrityError('Dynamic author module did not execute from a Python source file')
        executed.append(dict(module=name, **record))
    present = {row['module'] for row in executed}
    missing = set(required_modules) - present
    if missing:
        raise IntegrityError('Required author modules were not loaded from verified source: ' + ', '.join(sorted(missing)))
    return dict(cachePath=str(cache), copiedSources=copied, executedModules=sorted(executed, key=lambda row: row['module']))
