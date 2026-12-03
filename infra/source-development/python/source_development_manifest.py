"""Local, create-only bridge from a verified encoding checkpoint to native AR.

This module does not perform inference, contact storage, authenticate a remote
receipt, or establish original-to-canonical conversion by arithmetic. The host
must authenticate its hash-bound conversion/listening/publication evidence.
Actual retained encoding artifacts and native coverage records are reverified
here. Only complete raw codes, text controls, and provenance records are copied.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import pathlib
import re
import stat
import struct

from tokenization_checkpoint import TOKENIZER_SHA256, validate_checkpoint_ack
from whole_source_accounting import (
    CONTEXT_TOKENS, SourceIdentity, canonical_extent, require_sha256,
    require_whole_source, source_domain_plan, validate_progression_map,
    verify_tokenizer_evidence,
)


def _integer(value, name, minimum=0, maximum=(1 << 64) - 1):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f'{name} must be an integer in [{minimum},{maximum}]')
    return value


def _text(value, name, maximum, *, identifier=False):
    if not isinstance(value, str) or not value.strip() or '\0' in value:
        raise ValueError(f'{name} must be nonempty text without NUL')
    if len(value.encode('utf-8')) > maximum:
        raise ValueError(f'{name} exceeds native UTF-8 byte bound')
    if identifier and any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError(f'{name} contains an identifier control character')
    return value


def _keys(value, expected, name):
    if not isinstance(value, dict) or set(value) != set(expected):
        raise ValueError(f'{name} requires exactly: {", ".join(sorted(expected))}')


def _fingerprint(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def _read(path, maximum):
    path = pathlib.Path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size > maximum:
            raise ValueError('artifact must be a bounded regular file')
        if _fingerprint(before) != _fingerprint(path.stat(follow_symlinks=False)):
            raise ValueError('artifact identity changed before read')
        raw = stream.read(maximum + 1)
        if len(raw) != before.st_size or len(raw) > maximum:
            raise ValueError('artifact size changed during read')
        if (_fingerprint(before) != _fingerprint(os.fstat(stream.fileno())) or
                _fingerprint(before) != _fingerprint(path.stat(follow_symlinks=False))):
            raise ValueError('artifact changed while its bytes were read')
    return raw


def _confined(root, relative):
    root = pathlib.Path(root)
    if root.is_symlink() or not root.is_dir():
        raise ValueError('checkpoint root must be a real directory')
    if (not isinstance(relative, str) or not relative or
            any(not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,200}', part)
                or part in ('.', '..') for part in relative.split('/'))):
        raise ValueError('unsafe checkpoint artifact path')
    path = root
    for part in pathlib.PurePosixPath(relative).parts:
        path = path / part
        if path.is_symlink():
            raise ValueError('checkpoint artifact symlinks are forbidden')
    if not path.resolve(strict=True).is_relative_to(root.resolve(strict=True)):
        raise ValueError('checkpoint artifact escapes its root')
    return path


def _json(raw):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate JSON key in checkpoint receipt')
            result[key] = value
        return result
    def reject_constant(value):
        raise ValueError('nonfinite JSON value: ' + value)
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_constant)


def _json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True,
                       indent=2, allow_nan=False) + '\n').encode('utf-8')


def _source(value, name, *, primary=False):
    fields = {'assetId', 'sha256', 'sampleCount', 'sampleRateHz', 'channels', 'region'}
    if primary:
        fields.add('originalToCanonical')
    _keys(value, fields, name)
    _text(value['assetId'], name + ' assetId', 1024, identifier=True)
    _integer(value['sampleCount'], name + ' sampleCount', 1)
    _integer(value['sampleRateHz'], name + ' sampleRateHz', 1, (1 << 32) - 1)
    identity = SourceIdentity(value['sha256'], value['sampleCount'],
                              value['sampleRateHz'], value['channels'])
    require_whole_source(identity, value['region'])
    return identity


def _verified_checkpoint(checkpoint):
    _keys(checkpoint, {'receiptPath', 'receiptSha256', 'semanticPath',
                      'semanticSha256', 'coverage', 'durableCheckpoint'}, 'encoding checkpoint')
    require_sha256(checkpoint['receiptSha256'], 'encoding receipt hash')
    require_sha256(checkpoint['semanticSha256'], 'semantic artifact hash')
    receipt_path = pathlib.Path(checkpoint['receiptPath'])
    if receipt_path.name != 'encoding-checkpoint.json':
        raise ValueError('unexpected encoding receipt filename')
    root = receipt_path.parent
    receipt_path = _confined(root, 'encoding-checkpoint.json')
    receipt_raw = _read(receipt_path, 4 * 1024 * 1024)
    if hashlib.sha256(receipt_raw).hexdigest() != checkpoint['receiptSha256']:
        raise ValueError('encoding receipt bytes differ from the checkpoint hash')
    receipt = _json(receipt_raw)
    if (not isinstance(receipt, dict) or
            receipt.get('schemaVersion') != 'serviceroad.experimental.full-source-encoding.v1' or
            receipt.get('status') != 'encoded_and_verified_not_yet_durable' or
            receipt.get('newSemanticGenerationStarted') is not False or
            receipt.get('originalConversionEvidenceRequiredSeparately') is not True):
        raise ValueError('checkpoint is not a complete pre-generation encoding receipt')
    canonical = receipt.get('canonicalSource')
    _keys(canonical, {'sha256', 'region', 'channels'}, 'canonical source binding')
    region = canonical['region']
    if not isinstance(region, dict) or region.get('sampleRateHz') != 48000:
        raise ValueError('checkpoint canonical source must be 48 kHz')
    identity = SourceIdentity(canonical['sha256'], region.get('endSample'),
                              48000, canonical['channels'])
    require_whole_source(identity, region)
    require_sha256(receipt.get('nativeStagesSha256'), 'native stages executable hash')
    if receipt.get('semanticTokenizerSha256') != TOKENIZER_SHA256:
        raise ValueError('checkpoint used a different semantic tokenizer package')
    if receipt.get('dimensionPlan') != source_domain_plan(identity, identity.sample_count):
        raise ValueError('checkpoint dimension plan does not match canonical extent')
    manifest = receipt.get('artifacts')
    expected_names = {'encoded/semantic.i32', 'encoded/tokenizer-input-mono24.f32', 'tokenize.log'}
    if (not isinstance(manifest, list) or len(manifest) != 3 or
            {row.get('path') for row in manifest if isinstance(row, dict)} != expected_names):
        raise ValueError('checkpoint must bind exactly codes, complete mono input, and native log')
    by_name = {}
    for row in manifest:
        _keys(row, {'path', 'sha256', 'byteCount'}, 'checkpoint artifact')
        require_sha256(row['sha256'], 'checkpoint artifact hash')
        _integer(row['byteCount'], 'checkpoint artifact byteCount', 1)
        by_name[row['path']] = row
        path = _confined(root, row['path'])
        if path.stat().st_size != row['byteCount']:
            raise ValueError('checkpoint artifact byte count changed')
    codes_path = _confined(root, 'encoded/semantic.i32')
    if pathlib.Path(checkpoint['semanticPath']).absolute() != codes_path.absolute():
        raise ValueError('semantic path differs from the verified checkpoint artifact')
    coverage = verify_tokenizer_evidence(
        canonical_frames=identity.sample_count,
        mono_path=_confined(root, 'encoded/tokenizer-input-mono24.f32'),
        ids_path=codes_path, log_path=_confined(root, 'tokenize.log'))
    if coverage != receipt.get('coverage') or coverage != checkpoint['coverage']:
        raise ValueError('retained artifacts no longer match verified native whole-source coverage')
    expected_hashes = {'encoded/semantic.i32': coverage['codesSha256'],
                       'encoded/tokenizer-input-mono24.f32': coverage['monoSha256'],
                       'tokenize.log': coverage['logSha256']}
    if any(by_name[name]['sha256'] != digest for name, digest in expected_hashes.items()):
        raise ValueError('artifact hashes differ from coverage receipt')
    stage = receipt.get('stage')
    if (not isinstance(stage, dict) or stage.get('exitCode') != 0 or
            isinstance(stage.get('exitCode'), bool) or stage.get('terminationReason') is not None or
            stage.get('logSha256') != coverage['logSha256']):
        raise ValueError('native tokenization stage is not successfully bound to its log')
    log = _read(_confined(root, 'tokenize.log'), 16 * 1024 * 1024).decode('utf-8')
    conversions = re.findall(r'^SOURCE_CONVERSION canonical_frames=(\d+) mono24_samples=(\d+) count_remainder_48k=(\d+) original_pcm_lossless=false$', log, re.M)
    expected_conversion = (identity.sample_count, identity.sample_count // 2, identity.sample_count % 2)
    if len(conversions) != 1 or tuple(map(int, conversions[0])) != expected_conversion:
        raise ValueError('checkpoint lacks complete canonical-to-mono conversion evidence')
    ack = checkpoint['durableCheckpoint']
    validate_checkpoint_ack(ack, checkpoint['receiptSha256'], manifest)
    if (ack.get('schemaVersion') != 'serviceroad.experimental.encoding-publication.v1' or
            ack.get('status') != 'complete_encoding_durable_not_music_qualified'):
        raise ValueError('checkpoint lacks the completed durable publication acknowledgement')
    receipt_ack = ack.get('receipt')
    if (not isinstance(receipt_ack, dict) or receipt_ack.get('readbackVerified') is not True or
            receipt_ack.get('sha256') != checkpoint['receiptSha256'] or
            receipt_ack.get('byteCount') != len(receipt_raw)):
        raise ValueError('durable acknowledgement does not bind actual encoding receipt bytes')
    publication = ack.get('publicationReceipt')
    if not isinstance(publication, dict) or publication.get('readbackVerified') is not True:
        raise ValueError('durable publication marker has not been read back')
    require_sha256(publication.get('sha256'), 'durable publication marker hash')
    _integer(publication.get('byteCount'), 'durable publication marker bytes', 1)
    codes_raw = _read(codes_path, CONTEXT_TOKENS * 4)
    code_hash = hashlib.sha256(codes_raw).hexdigest()
    if code_hash != coverage['codesSha256'] or code_hash != checkpoint['semanticSha256']:
        raise ValueError('actual source codes differ from the durably verified artifact')
    return receipt, receipt_raw, identity, coverage, codes_raw


def _lineage(primary, original, canonical):
    lineage = primary['originalToCanonical']
    _keys(lineage, {'receiptSha256', 'originalSha256', 'originalRegion',
                    'canonicalSha256', 'canonicalRegion', 'readbackVerified',
                    'wholeOriginalConsumptionVerified'}, 'original-to-canonical binding')
    require_sha256(lineage['receiptSha256'], 'original-to-canonical receipt hash')
    if (lineage['readbackVerified'] is not True or
            lineage['wholeOriginalConsumptionVerified'] is not True or
            lineage['originalSha256'] != original.sha256 or
            lineage['canonicalSha256'] != canonical.sha256):
        raise ValueError('host-verified complete original-to-canonical identity binding is required')
    require_whole_source(original, lineage['originalRegion'])
    require_whole_source(canonical, lineage['canonicalRegion'])
    # Dimensional sanity is additional to, NOT a substitute for, the host's
    # authenticated whole-original conversion receipt and its readback.
    dimensional = canonical_extent(original, canonical.sample_count)
    return {'verificationRole': 'coordinator_attested_conversion_evidence',
            'independentOriginalRedecodePerformed': False,
            'binding': copy.deepcopy(lineage), 'dimensionalCheck': dimensional}


def _sampling(value, section_count):
    keys = {'seed', 'guidanceScale', 'prefillChunkTokens', 'temperature', 'topP',
            'topK', 'repetitionPenalty', 'penaltyWindow'}
    _keys(value, keys, 'sampling')
    _integer(value['seed'], 'seed', 0, (1 << 64) - section_count)
    _integer(value['prefillChunkTokens'], 'prefillChunkTokens', 0, CONTEXT_TOKENS)
    _integer(value['topK'], 'topK', 1, (1 << 32) - 1)
    _integer(value['penaltyWindow'], 'penaltyWindow', 1, 100)
    native = copy.deepcopy(value)
    for key, lower, upper, exclusive_lower in (
            ('guidanceScale', 0.0, 20.0, False), ('temperature', 0.0, 5.0, False),
            ('topP', 0.0, 1.0, True), ('repetitionPenalty', 0.0, float('inf'), True)):
        item = value[key]
        if type(item) not in (int, float) or not math.isfinite(item):
            raise ValueError(key + ' must be finite numeric data, not a boolean')
        try:
            rounded = struct.unpack('<f', struct.pack('<f', item))[0]
        except (OverflowError, struct.error) as error:
            raise ValueError(key + ' cannot be represented by native float32') from error
        if (not math.isfinite(rounded) or item > upper or rounded > upper or
                (item <= lower if exclusive_lower else item < lower) or
                (rounded <= lower if exclusive_lower else rounded < lower)):
            raise ValueError(key + ' is outside native sampling bounds')
        native[key] = rounded
    return native


def _quoted(value):
    # std::quoted grammar, not JSON escaping: file bodies retain exact UTF-8.
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'


def _write_new(root, relative, raw, artifacts):
    target = root / relative
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    row = {'path': relative, 'sha256': hashlib.sha256(raw).hexdigest(), 'byteCount': len(raw)}
    artifacts.append(row)
    return row


def emit_manifest(*, output_dir, checkpoint, primary, reference, progression_map,
                  listening_evidence_sha256, overall_style, sampling, models,
                  final_min_new_codes):
    """Emit the frozen native CLI grammar only after all local evidence checks.

    Host obligations: authenticate originalToCanonical and listening evidence;
    authorize the request and budget; obtain the durable readbacks; preserve
    immutable model/tokenizer directories; run real-tokenizer context preflight
    before AR loading; and bind outputs to the same request. No default musical
    duration, sampling setting, source identity, or conversion is invented here.
    """
    # Snapshot caller-owned records so later mutation cannot alter our binding.
    checkpoint, primary, reference, progression_map, sampling, models = copy.deepcopy(
        (checkpoint, primary, reference, progression_map, sampling, models))
    original = _source(primary, 'primary', primary=True)
    reference_identity = _source(reference, 'reference')
    receipt, receipt_raw, canonical, coverage, codes_raw = _verified_checkpoint(checkpoint)
    lineage = _lineage(primary, original, canonical)
    require_sha256(listening_evidence_sha256, 'listening evidence hash')
    if not isinstance(progression_map, dict) or progression_map.get('listeningEvidenceSha256') != listening_evidence_sha256:
        raise ValueError('progression map is not bound to the host-verified listening evidence')
    progression = validate_progression_map(reference_identity, progression_map)
    _text(overall_style, 'overall style', 4096)
    sections = progression['nativeSections']
    if not 1 <= len(sections) <= CONTEXT_TOKENS or len(progression_map['observations']) > 4096:
        raise ValueError('observation or section count exceeds native manifest bounds')
    seen = set()
    for section in sections:
        key = _text(section['sectionId'], 'section ID', 256, identifier=True)
        _text(section['nativeStyle'], 'native style', 4096)
        if key in seen or len(section['observationIds']) != len(set(section['observationIds'])):
            raise ValueError('duplicate section identity or observation link')
        seen.add(key)
        _integer(section['maxNewCodes'], 'section maximum new codes', 1, CONTEXT_TOKENS)
    for observation in progression_map['observations']:
        _text(observation['id'], 'observation ID', 256, identifier=True)
        _text(observation['evidenceExcerpt'], 'evidence excerpt', 16384)
        _text(observation['uncertainty'], 'evidence uncertainty', 4096)
    _integer(final_min_new_codes, 'final minimum new codes', 1, sections[-1]['maxNewCodes'])
    if coverage['semanticCodeCount'] + progression['outputCodes'] >= CONTEXT_TOKENS:
        raise ValueError('source plus new-code budgets leave no native text-prefix room; truncation forbidden')
    native_sampling = _sampling(sampling, len(sections))
    _keys(models, {'baseModelSha256', 'textTokenizerSha256', 'nativeSourceCommit'}, 'base-model binding')
    require_sha256(models['baseModelSha256'], 'base AR model hash')
    require_sha256(models['textTokenizerSha256'], 'text tokenizer hash')
    if not isinstance(models['nativeSourceCommit'], str) or not re.fullmatch(r'[0-9a-f]{40}', models['nativeSourceCommit']):
        raise ValueError('native source commit must be an explicit lowercase Git SHA-1')
    # Reject unserializable/nonfinite provenance before creating any output.
    _json_bytes({'checkpoint': checkpoint, 'primary': primary, 'reference': reference,
                 'progressionMap': progression_map, 'sampling': sampling, 'models': models})

    root = pathlib.Path(output_dir).absolute()
    if root.parent.is_symlink() or not root.parent.is_dir():
        raise ValueError('manifest parent must be an existing real directory')
    root.mkdir(mode=0o700, parents=False, exist_ok=False)
    (root / 'observations').mkdir(mode=0o700)
    (root / 'sections').mkdir(mode=0o700)
    artifacts = []
    _write_new(root, 'semantic.i32', codes_raw, artifacts)
    _write_new(root, 'overall-style.txt', overall_style.encode('utf-8'), artifacts)
    _write_new(root, 'encoding-checkpoint.json', receipt_raw, artifacts)
    _write_new(root, 'encoding-acknowledgement.json', _json_bytes(checkpoint['durableCheckpoint']), artifacts)
    _write_new(root, 'progression-map.json', _json_bytes(progression_map), artifacts)
    _write_new(root, 'original-to-canonical-binding.json', _json_bytes(lineage), artifacts)
    lines = [
        'SERVICEROAD_SOURCE_DEVELOPED_V1', 'style "overall-style.txt"',
        'primary ' + ' '.join([
            _quoted(primary['assetId']), original.sha256, str(original.sample_rate),
            str(original.sample_count), str(coverage['monoSamples24k']), '0',
            str(coverage['monoSamples24k']), coverage['monoSha256'], checkpoint['receiptSha256'],
            coverage['codesSha256'], '"semantic.i32"']),
        'reference ' + ' '.join([_quoted(reference['assetId']), reference_identity.sha256,
            str(reference_identity.sample_rate), str(reference_identity.sample_count), listening_evidence_sha256]),
        'models ' + ' '.join([models['baseModelSha256'], models['textTokenizerSha256'], models['nativeSourceCommit']]),
        'sampling ' + ' '.join(str(native_sampling[k]) for k in (
            'seed', 'guidanceScale', 'prefillChunkTokens', 'temperature', 'topP',
            'topK', 'repetitionPenalty', 'penaltyWindow')),
        'observations ' + str(len(progression_map['observations']))]
    for index, observation in enumerate(progression_map['observations']):
        excerpt = f'observations/{index:04d}.excerpt.txt'
        uncertainty = f'observations/{index:04d}.uncertainty.txt'
        _write_new(root, excerpt, observation['evidenceExcerpt'].encode('utf-8'), artifacts)
        _write_new(root, uncertainty, observation['uncertainty'].encode('utf-8'), artifacts)
        lines.append('observation ' + ' '.join([_quoted(observation['id']),
            str(observation['startSample']), str(observation['endSample']), _quoted(excerpt), _quoted(uncertainty)]))
    lines.append('sections ' + str(len(sections)))
    for index, section in enumerate(sections):
        path = f'sections/{index:04d}.style.txt'
        row = _write_new(root, path, section['nativeStyle'].encode('utf-8'), artifacts)
        if row['sha256'] != section['nativeStyleSha256']:
            raise ValueError('native control text changed during emission')
        minimum = section['maxNewCodes'] if index + 1 < len(sections) else final_min_new_codes
        lines.append('section ' + ' '.join([_quoted(section['sectionId']), str(minimum),
            str(section['maxNewCodes']), _quoted(path), str(len(section['observationIds'])),
            *(_quoted(link) for link in section['observationIds'])]))
    lines.append('end')
    manifest_row = _write_new(root, 'source-development.manifest', ('\n'.join(lines) + '\n').encode('utf-8'), artifacts)
    binding = {'schemaVersion': 'serviceroad.experimental.semantic-manifest-binding.v1',
        'status': 'local_manifest_ready_not_native_preflight_or_inference',
        'manifestSha256': manifest_row['sha256'], 'encodingReceiptSha256': checkpoint['receiptSha256'],
        'primary': primary, 'reference': reference,
        'listeningEvidenceSha256': listening_evidence_sha256,
        'models': {**models, 'semanticRole': 'base_ar', 'semanticLoraAdapters': []},
        'samplingRequested': sampling, 'samplingNativeFloat32': native_sampling,
        'finalMinNewCodes': final_min_new_codes, 'progressionValidation': progression,
        'originalConversionVerificationRole': lineage['verificationRole'],
        'independentOriginalRedecodePerformed': False,
        'remoteAcknowledgementAuthentication': 'trusted_host_completed_readback',
        'nativeContextPreflightRequired': True, 'immutableModelDirectoryRequired': True,
        'sourceTruncationApplied': False, 'neuralInferencePerformed': False,
        'artifacts': copy.deepcopy(artifacts)}
    binding_row = _write_new(root, 'manifest-binding.json', _json_bytes(binding), artifacts)
    directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return {'manifestPath': str(root / 'source-development.manifest'),
        'manifestSha256': manifest_row['sha256'], 'artifactRoot': str(root),
        'artifacts': artifacts, 'progressionValidation': progression,
        'bindingReceiptPath': str(root / 'manifest-binding.json'),
        'bindingReceiptSha256': binding_row['sha256']}
