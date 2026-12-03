"""Lazy, hash-verified original-author conversion helpers. Never loads a model.

No replacement score, tokenizer, or MIDI serializer is implemented here. The four
pure timing/text helpers are extracted from the exact pinned author source to
avoid importing its unused torch inference implementation during conversion.
"""
import ast
import copy
import hashlib
import importlib
import json
from pathlib import Path
import sys
import types

HERE = Path(__file__).resolve().parent
PURE_NAMES = {'event_time_map', 'clone_decoded_event', 'stitched_window_events', 'field_text'}
PURE_FILES = {'tokenization_sheetsage2.py', 'schema_sheetsage2.py', 'durations_sheetsage2.py',
              'labels_sheetsage2.py', 'chord_spelling_sheetsage2.py', 'midi_sheetsage2.py',
              'io_sheetsage2.py', 'notation_sheetsage2.py', 'exports_sheetsage2.py', 'generation_sheetsage2.py'}


def verified_sources(paths, *, all_files=False):
    paths = [Path(p).resolve() for p in paths]
    rows = json.loads((HERE / 'author-sources.json').read_text())
    found = {}
    for row in rows:
        if not all_files and row['name'] not in PURE_FILES:
            continue
        path = next((p / row['name'] for p in paths if (p / row['name']).is_file()), None)
        if path is None:
            raise ValueError('Missing pinned author source: ' + row['name'])
        data = path.read_bytes()
        if len(data) != row['bytes'] or hashlib.sha256(data).hexdigest() != row['sha256']:
            raise ValueError('Pinned author source integrity mismatch: ' + row['name'])
        found[row['name']] = path
    return found


class AuthorHelpers:
    def __init__(self, source_paths):
        found = verified_sources(source_paths)
        # Dependencies are imported only when a caller explicitly starts conversion.
        import numpy as np
        package_name = '_serviceroad_pinned_author_' + hashlib.sha256(
            '\n'.join(str(p) for p in found.values()).encode()).hexdigest()[:16]
        package = types.ModuleType(package_name)
        package.__path__ = list(dict.fromkeys(str(Path(p).resolve()) for p in source_paths))
        sys.modules[package_name] = package
        generation = types.ModuleType(package_name + '.generation_sheetsage2')
        generation.__dict__.update(np=np, copy=copy)
        source = found['generation_sheetsage2.py']
        nodes = [node for node in ast.parse(source.read_text()).body
                 if isinstance(node, ast.FunctionDef) and node.name in PURE_NAMES]
        if {node.name for node in nodes} != PURE_NAMES:
            raise ValueError('Pinned author timing helper set changed')
        exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), 'exec'), generation.__dict__)
        sys.modules[generation.__name__] = generation
        self.generation = generation
        self.tokenizer = importlib.import_module(package_name + '.tokenization_sheetsage2').SheetSage2Tokenizer(
            expected_fingerprint='5ba3325af0344c7f')
        self.exports = importlib.import_module(package_name + '.exports_sheetsage2')
        self.notation = importlib.import_module(package_name + '.notation_sheetsage2')
        self.sources = found

    def decode(self, token_records, duration):
        if len(token_records) != 1:
            raise ValueError('This backend supports exactly one author window')
        record = token_records[0]
        if record.get('window_index') != 0 or record.get('start') != 0 or record.get('accept_start') != 0:
            raise ValueError('Unsupported nonzero or overlapping author window')
        if record.get('accept_end') != duration or record.get('end') != duration:
            raise ValueError('Author window differs from the exact prepared WAV extent')
        raw = self.tokenizer.decode_sequence(record['tokens'], strict=True)
        lookup = self.generation.event_time_map(raw, 300.0)
        selected = self.generation.stitched_window_events(raw, lookup, 0., 0., duration, duration, 0)
        selected.sort(key=lambda e: (e['time'], e['global_subbeat']))
        decoded = dict(schema_version=self.tokenizer.schema_version, prompts=raw['prompts'], events=selected, has_eos=True)
        return raw, decoded, lookup
