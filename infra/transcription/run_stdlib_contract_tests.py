#!/usr/bin/env python3
"""CI's offline, standard-library-only adapter contract profile.

No fixture conversion, dependency installation, model import, weights, inference,
GPU, or network. Run with python -I -S so user/site packages cannot participate.
The optional recorded-evidence test class is reported as skipped, not as passed.
"""
import importlib.abc
import os
from pathlib import Path
import sys
import unittest


class NoModelDependencies(importlib.abc.MetaPathFinder):
    forbidden = {'torch', 'torchaudio', 'transformers', 'huggingface_hub', 'numpy',
                 'scipy', 'pretty_midi', 'mir_eval', 'mido', 'safetensors', 'jsonschema'}

    def find_spec(self, fullname, path=None, target=None):
        if fullname.split('.', 1)[0] in self.forbidden:
            raise AssertionError('Stdlib contract profile attempted a forbidden model/conversion dependency: ' + fullname)
        return None


def no_network(event, args):
    if event.startswith('socket.'):
        raise AssertionError('Stdlib contract profile attempted network/socket access: ' + event)


def main():
    if not sys.flags.isolated or not sys.flags.no_site:
        raise SystemExit('Run this CI profile with python -I -S; no site or user dependencies are allowed')
    sys.meta_path.insert(0, NoModelDependencies())
    sys.addaudithook(no_network)
    os.environ['SHEETSAGE2_STDLIB_ONLY'] = '1'
    here = Path(__file__).resolve().parent
    suite = unittest.defaultTestLoader.discover(str(here / 'tests'), pattern='test_*.py')
    print('OFFLINE STDLIB CONTRACT PROFILE: no weights, model inference, GPU, network, or extra dependencies.', flush=True)
    print('Recorded-source conversion tests are separately qualified and are not CI passes.', flush=True)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == '__main__':
    sys.exit(main())
