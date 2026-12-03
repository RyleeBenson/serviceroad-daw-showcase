#!/usr/bin/env python3
"""Bounded offline sfizz adapter. Paths come from trusted worker configuration,
never from a public request. This CLI does not install or download dependencies.
"""
import argparse
import ctypes as C
import hashlib
import json
import math
import os
import re
from pathlib import Path
import struct
import sys
import tempfile
import resource


NATIVE_VOICE_CAPACITY = 256


def observe_voice_capacity(active, maximum):
    # Conservative global-pool boundary, not a detector for intentional SFZ
    # note/group polyphony or off_by choke behavior.
    if type(active) is not int or active < 0 or active >= NATIVE_VOICE_CAPACITY:
        raise ValueError("Global sampler voice capacity reached; no audio is published")
    return max(active, maximum)


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def checked_path(value, expected, root):
    path = Path(value).resolve(strict=True)
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Runtime input is outside the configured asset root")
    if digest(path) != expected:
        raise ValueError("Runtime input digest mismatch")
    return path


def verify_instrument_dependencies(instrument, inventory):
    """Closed dependency check for admitted literal-path SFZ profiles.

    sfizz 1.2.3 resolves nested includes and samples against the original SFZ
    directory. Dynamic paths/default_path are deliberately not admitted here.
    """
    visited, dependencies = set(), set()
    base = instrument.parent

    def member(value):
        if not value or '$' in value or value.startswith('*'):
            raise ValueError('Dynamic SFZ dependency paths are not qualified')
        candidate = Path(value.replace('\\', '/'))
        candidate = (candidate if candidate.is_absolute() else base / candidate).resolve(strict=True)
        if candidate not in inventory:
            raise ValueError('Referenced SFZ dependency is absent from the pinned manifest')
        dependencies.add(candidate)
        return candidate

    def walk(file, depth=0):
        if depth > 32:
            raise ValueError('SFZ dependency nesting exceeds configured limit')
        if file in visited:
            return
        visited.add(file)
        if file.stat().st_size > 10 * 1024 * 1024:
            raise ValueError('SFZ source exceeds configured limit')
        text = file.read_text()
        text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
        text = re.sub(r'//[^\r\n]*', '', text)
        if re.search(r'\bdefault_path\s*=', text):
            raise ValueError('SFZ default_path requires separate dependency qualification')
        includes = re.findall(r'#include\s+"([^"\r\n]+)"', text)
        if len(includes) != len(re.findall(r'#include\b', text)):
            raise ValueError('Unqualified SFZ include syntax')
        for value in includes:
            walk(member(value), depth + 1)
        samples = re.findall(r'\bsample\s*=\s*([^\r\n<]*?)(?=\s+\w+\s*=|[\r\n<]|$)', text)
        if len(samples) != len(re.findall(r'\bsample\s*=', text)):
            raise ValueError('Unqualified SFZ sample syntax')
        for value in samples:
            # sfizz's built-in silent source is used by drum choke regions;
            # it has no external dependency and is pinned by the engine binary.
            if value.strip() != '*silence':
                member(value.strip())

    walk(instrument)
    return len(dependencies)


def verify_sample_manifest(job, root, instrument=None):
    """Verify the pinned asset pack before loading its trusted instrument profile.

    This is provenance validation, not a sandbox for arbitrary user SFZ programs.
    The worker must only select previously admitted profiles and dependency packs.
    """
    manifest = checked_path(job['sampleManifestPath'], job['sampleManifestSha256'], root)
    sample_root = Path(job['sampleRoot']).resolve(strict=True)
    if not sample_root.is_relative_to(root) or not sample_root.is_dir():
        raise ValueError('Sample pack is outside the configured asset root')
    if manifest.stat().st_size > 10 * 1024 * 1024:
        raise ValueError('Sample manifest exceeds configured limit')
    files = json.loads(manifest.read_text())['files']
    if not isinstance(files, list) or not 1 <= len(files) <= 20000:
        raise ValueError('Invalid sample manifest inventory')
    paths, inventory, total = set(), set(), 0
    for entry in files:
        relative = entry['path']
        size = entry['bytes']
        if not isinstance(relative, str) or relative in paths or Path(relative).is_absolute() or '..' in Path(relative).parts:
            raise ValueError('Invalid sample manifest path')
        paths.add(relative)
        if type(size) is not int or size < 0:
            raise ValueError('Invalid sample manifest size')
        total += size
        if total > 8 * 1024 ** 3:
            raise ValueError('Sample pack exceeds configured size limit')
        path = (sample_root / relative).resolve(strict=True)
        if not path.is_relative_to(sample_root) or not path.is_file() or path.stat().st_size != size:
            raise ValueError('Sample manifest size or containment mismatch')
        checked_path(path, entry['sha256'], sample_root)
        inventory.add(path)
    result = {'sha256': job['sampleManifestSha256'], 'fileCount': len(files), 'totalBytes': total}
    if instrument is not None:
        result['verifiedDependencyCount'] = verify_instrument_dependencies(instrument, inventory)
    return result


def validate_job(job):
    """Validate identity and commands before loading native code or creating audio."""
    if job.get("schemaVersion") != 1:
        raise ValueError("Unsupported render job schema")
    source = job.get("sourceRoot")
    if not isinstance(source, dict):
        raise ValueError("A revision-pinned source root is required")
    for key in ("songId", "revisionId"):
        if not isinstance(source.get(key), str) or not re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", source[key]):
            raise ValueError("Invalid source identity")
    if source.get('scoreSourceKind') == 'scoped_material':
        if source.get('compositionSha256') is not None or source.get('scoreSourceSha256') != source.get('scopedMaterialSha256'):
            raise ValueError('Scoped material cannot claim a complete composition')
        score_digest = source.get('scoreSourceSha256')
    else:
        score_digest = source.get('compositionSha256')
    for value in (source.get("documentSha256"), score_digest, job.get("librarySha256"), job.get("instrumentSha256"), job.get('sampleManifestSha256'), job.get('adapterSha256'), job.get('compilerSha256')):
        if not isinstance(value, str) or not re.fullmatch(r"[a-f0-9]{64}", value):
            raise ValueError("Missing or invalid pinned digest")
    schedule = job["schedule"]
    if schedule.get("schemaVersion") != 1:
        raise ValueError("Unsupported command schema")
    for key in ("partId", "profileId"):
        if not isinstance(schedule.get(key), str) or not 1 <= len(schedule[key]) <= 256:
            raise ValueError("Missing part or profile identity")
    unsigned = {key: value for key, value in schedule.items() if key != "commandsSha256"}
    actual_hash = hashlib.sha256(json.dumps(unsigned, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
    if actual_hash != schedule.get("commandsSha256"):
        raise ValueError("Command schedule digest mismatch")
    rate, frames = schedule["sampleRateHz"], schedule["outputFrames"]
    lanes = schedule["lanes"]
    if rate not in (44100, 48000, 88200, 96000) or type(frames) is not int or not 1 <= frames <= rate * 1800:
        raise ValueError("Render rate or duration exceeds configured limits")
    if not isinstance(lanes, list) or len(lanes) > 8:
        raise ValueError("This adapter supports at most eight isolated lanes per part")
    event_count, lane_ids = 0, set()
    for lane in lanes:
        if not isinstance(lane.get("id"), str) or not lane["id"] or lane["id"] in lane_ids:
            raise ValueError("Invalid or duplicate lane identity")
        lane_ids.add(lane["id"])
        if not isinstance(lane.get("events"), list):
            raise ValueError("Invalid lane event list")
        previous = -1
        for event in lane["events"]:
            frame, key = event["frame"], event["key"]
            if type(frame) is not int or not 0 <= frame <= frames or frame < previous or type(key) is not int or not 0 <= key <= 127:
                raise ValueError("Invalid or unsorted instrument event")
            previous = frame
            if event["type"] not in ("note_on", "note_off"):
                raise ValueError("Unsupported instrument operation")
            if event["type"] == "note_on" and (type(event.get("velocity")) is not int or not 1 <= event["velocity"] <= 127):
                raise ValueError("Invalid note velocity")
            if event["type"] == "note_on" and frame == frames:
                raise ValueError("Note begins outside rendered audio")
            event_count += 1
    if event_count > 100000:
        raise ValueError("Too many instrument events")
    return schedule


def run(job, output, root):
    schedule = validate_job(job)
    # This adapter targets the qualified Linux worker. Limits affect this child
    # only, not the API process or host security configuration.
    limits = job.get('sourceResourceLimits')
    if limits is not None:
        if limits != {'memoryBytes': 536870912, 'cpuSeconds': 120, 'maxOutputSeconds': 300, 'maxIsolatedLanes': 2}:
            raise ValueError('Unsupported source performer resource envelope')
        if schedule['outputFrames'] > schedule['sampleRateHz'] * limits['maxOutputSeconds'] or len(schedule['lanes']) > limits['maxIsolatedLanes']:
            raise ValueError('Source performance exceeds its bounded duration or lanes')
    memory_limit = limits['memoryBytes'] if limits is not None else 8 * 1024 ** 3
    resource.setrlimit(resource.RLIMIT_AS, (memory_limit, memory_limit))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))
    max_file_bytes = schedule['outputFrames'] * 8 + 44
    resource.setrlimit(resource.RLIMIT_FSIZE, (max_file_bytes, max_file_bytes))
    if digest(__file__) != job['adapterSha256']:
        raise ValueError('Performer adapter implementation changed')
    library = checked_path(job["libraryPath"], job["librarySha256"], root)
    instrument = checked_path(job["instrumentPath"], job["instrumentSha256"], root)
    sample_manifest = verify_sample_manifest(job, root, instrument)
    rate, frames, lanes = schedule["sampleRateHz"], schedule["outputFrames"], schedule["lanes"]
    if output.exists():
        raise FileExistsError("Output already exists; accepted audio must not be replaced")
    f = C.CDLL(str(library))
    pointer, integer = C.c_void_p, C.c_int

    def bind(name, result, arguments):
        function = getattr(f, name)
        function.restype, function.argtypes = result, arguments
        return function

    create = bind("sfizz_create_synth", pointer, [])
    free = bind("sfizz_free", None, [pointer])
    set_rate = bind("sfizz_set_sample_rate", None, [pointer, C.c_float])
    set_block = bind("sfizz_set_samples_per_block", None, [pointer, integer])
    load = bind("sfizz_load_file", C.c_bool, [pointer, C.c_char_p])
    offline = bind("sfizz_enable_freewheeling", None, [pointer])
    unknown = bind("sfizz_get_unknown_opcodes", pointer, [pointer])
    free_memory = bind("sfizz_free_memory", None, [pointer])
    set_voices = bind("sfizz_set_num_voices", None, [pointer, integer])
    get_voices = bind("sfizz_get_num_voices", integer, [pointer])
    active_voices = bind("sfizz_get_num_active_voices", integer, [pointer])
    note_on = bind("sfizz_send_note_on", None, [pointer, integer, integer, integer])
    note_off = bind("sfizz_send_note_off", None, [pointer, integer, integer, integer])
    render = bind("sfizz_render_block", None, [pointer, C.POINTER(C.POINTER(C.c_float)), integer, integer])
    synths = []
    maximum_active_voices = [0] * len(lanes)
    block_size = 256
    peak, energy, nonfinite = 0.0, 0.0, 0
    pending = None
    try:
        for lane in lanes:
            synth = create()
            if not synth:
                raise RuntimeError("Instrument allocation failed")
            synths.append((synth, lane["events"], 0))
            set_rate(synth, rate)
            set_block(synth, block_size)
            offline(synth)
            if not load(synth, str(instrument).encode()):
                raise ValueError("Instrument could not be loaded")
            set_voices(synth, NATIVE_VOICE_CAPACITY)
            if get_voices(synth) != NATIVE_VOICE_CAPACITY:
                raise ValueError("Sampler voice capacity configuration was not applied")
            value = unknown(synth)
            unsupported = C.string_at(value).decode() if value else ""
            if value:
                free_memory(value)
            if unsupported:
                raise ValueError("Unqualified instrument opcodes: " + unsupported)
        # Publish a fully written artifact atomically, without replacing any file.
        # The private temporary file is removed if rendering fails.
        with tempfile.NamedTemporaryFile(mode="wb", dir=output.parent, prefix=".sfizz-pending-", delete=False) as target:
            pending = Path(target.name)
            payload_bytes = frames * 8
            target.write(struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + payload_bytes, b"WAVE", b"fmt ", 16, 3, 2, rate, rate * 8, 8, 32, b"data", payload_bytes))
            for start in range(0, frames, block_size):
                count = min(block_size, frames - start)
                mix = [0.0] * (count * 2)
                for index, (synth, events, cursor) in enumerate(synths):
                    while cursor < len(events) and events[cursor]["frame"] < start + count:
                        event = events[cursor]
                        (note_on if event["type"] == "note_on" else note_off)(synth, event["frame"] - start, event["key"], event.get("velocity", 0))
                        maximum_active_voices[index] = observe_voice_capacity(active_voices(synth), maximum_active_voices[index])
                        cursor += 1
                    synths[index] = (synth, events, cursor)
                    left, right = (C.c_float * count)(), (C.c_float * count)()
                    channels = (C.POINTER(C.c_float) * 2)(left, right)
                    render(synth, channels, 2, count)
                    maximum_active_voices[index] = observe_voice_capacity(active_voices(synth), maximum_active_voices[index])
                    for frame in range(count):
                        mix[frame * 2] += left[frame]
                        mix[frame * 2 + 1] += right[frame]
                for value in mix:
                    if not math.isfinite(value):
                        nonfinite += 1
                    else:
                        peak = max(peak, abs(value))
                        energy += value * value
                if nonfinite:
                    raise ValueError("Instrument produced non-finite audio")
                target.write(struct.pack("<" + "f" * len(mix), *mix))
            target.flush()
            os.fsync(target.fileno())
        os.link(pending, output)
    finally:
        for synth, _, _ in synths:
            free(synth)
        if pending is not None:
            pending.unlink(missing_ok=True)
    return {"schemaVersion": 1, "sampleRateHz": rate, "channels": 2, "sampleCount": frames, "sha256": digest(output), "peak": peak, "rms": math.sqrt(energy / (frames * 2)), "librarySha256": job["librarySha256"], "instrumentSha256": job["instrumentSha256"], "adapterSha256": job['adapterSha256'], "compilerSha256": job['compilerSha256'], "sampleManifest": sample_manifest, "commandsSha256": schedule["commandsSha256"], "sourceRoot": job["sourceRoot"], "globalVoiceCapacity": NATIVE_VOICE_CAPACITY, "maximumActiveVoicesPerLane": maximum_active_voices, "peakResidentKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss, "sourceResourceLimits": job.get("sourceResourceLimits"), "qualification": "rendered_not_owner_reviewed"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--asset-root", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(8 * 1024 * 1024 + 1)
        if len(raw) > 8 * 1024 * 1024:
            raise ValueError("Render job exceeds input limit")
        print(json.dumps(run(json.loads(raw), Path(args.output), Path(args.asset_root).resolve(strict=True))))
    except Exception as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        sys.exit(1)
