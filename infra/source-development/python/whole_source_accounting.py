"""Pure preflight/evidence checks for experimental native waveform development.

No network, inference, source modification, or paid dispatch. Plans are not proof
of observed consumption. Coverage is separated by original, canonical, mono24,
semantic, and decoded domains; no implicit crop/pad/retime is permitted.
"""
from __future__ import annotations

import hashlib
import math
import os
import pathlib
import re
import struct
from dataclasses import dataclass, asdict
from fractions import Fraction

CONTEXT_TOKENS = 24576
TOKEN_RATE = 25
VAE_MAX_FRAMES = 24576
ACCEPTED_ARTIFACT_CAP = 64 * 1024 * 1024


def integer(value, name, minimum=0):
    if type(value) is not int or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}")
    return value


def sha256_file(path):
    result = hashlib.sha256()
    with pathlib.Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def require_sha256(value, name):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError(f"{name} must be lowercase SHA-256")
    return value


@dataclass(frozen=True)
class SourceIdentity:
    sha256: str
    sample_count: int
    sample_rate: int
    channels: int

    def __post_init__(self):
        require_sha256(self.sha256, "source hash")
        integer(self.sample_count, "source sample_count", 1)
        integer(self.sample_rate, "source sample_rate", 1)
        if type(self.channels) is not int or self.channels not in (1, 2):
            raise ValueError("source channels must be one or two")

    def full_region(self):
        return {"startSample": 0, "endSample": self.sample_count,
                "sampleRateHz": self.sample_rate}


def require_whole_source(identity, region):
    if not isinstance(region, dict) or set(region) != {"startSample", "endSample", "sampleRateHz"}:
        raise ValueError("full-source region requires exact decoded-frame bounds")
    for key in region:
        integer(region[key], key)
    if region != identity.full_region():
        raise ValueError("full-source request must include the entire immutable source")


def canonical_extent(identity, observed_frames_48k):
    """Bound sample-rate rounding only, never select a shorter musical region.

    This is dimensional validation, NOT evidence a resampler consumed all frames.
    Original full decoder/resampler evidence must additionally be retained.
    """
    integer(observed_frames_48k, "canonical frame count", 1)
    ideal = Fraction(identity.sample_count * 48000, identity.sample_rate)
    low, high = math.floor(ideal), math.ceil(ideal)
    if observed_frames_48k not in {low, high}:
        raise ValueError("canonical extent differs by more than rate-conversion rounding")
    return {"originalSampleCount": identity.sample_count,
            "originalSampleRateHz": identity.sample_rate,
            "canonicalFrames48k": observed_frames_48k,
            "idealCanonicalFrames": {"numerator": ideal.numerator, "denominator": ideal.denominator},
            "roundingDeltaCanonicalFrames": float(observed_frames_48k - ideal),
            "fullOriginalConsumptionProven": False}


def tokenizer_windows(mono_samples):
    """Exact existing qualified semantic-tail-coverage.patch window algorithm."""
    integer(mono_samples, "mono24 sample count", 24000)
    output, offset = [], 0
    while offset < mono_samples:
        remaining = mono_samples - offset
        merge = 720000 < remaining < 744000
        count = remaining if merge else min(720000, remaining)
        if not 24000 <= count < 744000:
            raise ValueError("uncovered subsecond tail")
        output.append({"offset": offset, "count": count, "mergedTail": merge})
        offset += count
    return output


def token_count_from_canonical(canonical_frames):
    integer(canonical_frames, "canonical frames", 48000)
    mono_samples = canonical_frames // 2
    return (mono_samples * 25 + 12000) // 24000


def source_domain_plan(identity, observed_frames_48k):
    plan = canonical_extent(identity, observed_frames_48k)
    mono = observed_frames_48k // 2
    count = token_count_from_canonical(observed_frames_48k)
    decoded = 1920 * count - 64
    plan.update({"monoSamples24k": mono,
                 "canonicalToMonoCountRemainder48kFrames": observed_frames_48k % 2,
                 "monoCoverageDomain": "all mono24 samples after resampling, not PCM identity",
                 "expectedSourceCodes": count,
                 "tokenizerWindows": tokenizer_windows(mono),
                 "predictedFixedCodeDecodedFrames48k": decoded,
                 "predictedFixedCodeOutputMinusCanonicalFrames": decoded - observed_frames_48k,
                 "decodedStereoFloat32WavBytes": 44 + decoded * 8,
                 "selectedCanonicalFloat32WavBytes": 44 + observed_frames_48k * identity.channels * 4,
                 "observedRuntimeEvidence": False})
    return plan


def acoustic_chunks(code_count, prefix_count, context_length=CONTEXT_TOKENS):
    integer(code_count, "code count", 1)
    integer(prefix_count, "prefix count", 1)
    integer(context_length, "context length", 1)
    if context_length > CONTEXT_TOKENS or prefix_count + 3 >= context_length:
        raise ValueError("invalid acoustic context")
    capacity = (context_length - prefix_count - 3) // 2
    if capacity < 1:
        raise ValueError("prefix leaves no acoustic frame capacity")
    return [{"startCode": begin, "endCode": min(begin + capacity, code_count),
             "prefixTokenCount": prefix_count,
             "totalContextTokenCount": prefix_count + 2 * min(capacity, code_count - begin) + 3}
            for begin in range(0, code_count, capacity)]


def semantic_section_contexts(source_code_count, sections):
    """Preflight ALL worst-case section budgets before any native sampling."""
    integer(source_code_count, "complete source code count", 1)
    if not isinstance(sections, list) or not sections:
        raise ValueError("at least one section is required")
    previous, contexts = 0, []
    for index, section in enumerate(sections):
        positive = integer(section["positivePrefixTokens"], "positive prefix token count", 1)
        negative = section.get("negativePrefixTokens")
        if negative is not None:
            integer(negative, "negative prefix token count", 1)
        budget = integer(section["maxNewCodes"], "maximum new section codes", 1)
        p = positive + source_code_count + previous
        n = negative + source_code_count + previous if negative is not None else None
        if p + budget > CONTEXT_TOKENS or (n is not None and n + budget > CONTEXT_TOKENS):
            raise ValueError(f"section {index} would exceed native context; source truncation is forbidden")
        contexts.append({"sectionIndex": index, "fullSourceCodes": source_code_count,
                         "priorNewCodesWorstCase": previous, "positivePrefillTokens": p,
                         "negativePrefillTokens": n, "maxNewCodes": budget,
                         "totalWorstCaseTokens": max(p, n or 0) + budget})
        previous += budget
    if previous > VAE_MAX_FRAMES:
        raise ValueError("new output exceeds VAE latent frame bound")
    return {"sections": contexts, "newOutputCodesMax": previous,
            "sourceCodesInDecodedOutput": 0,
            "newOutputFrames48kMax": 1920 * previous - 64,
            "newStereoFloat32WavBytesMax": 44 + 8 * (1920 * previous - 64),
            "totalPositivePrefillTokens": sum(x["positivePrefillTokens"] for x in contexts),
            "totalNegativePrefillTokens": sum(x["negativePrefillTokens"] or 0 for x in contexts),
            "prefixCacheReusePermitted": False,
            "reason": "Changed text changes source-conditioned KV state; reuse is not exact."}


def verify_tokenizer_evidence(*, canonical_frames, mono_path, ids_path, log_path):
    """Verify actual artifact/log bytes, not a requested coverage declaration."""
    integer(canonical_frames, "canonical frames", 48000)
    mono_count = canonical_frames // 2
    mono_path, ids_path, log_path = map(pathlib.Path, (mono_path, ids_path, log_path))
    def identity(stat):
        return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    def unchanged(path, stream, initial):
        if identity(initial) != identity(os.fstat(stream.fileno())) or identity(initial) != identity(path.stat()):
            raise ValueError('artifact changed while verifying its bytes')
    mono_hash = hashlib.sha256()
    with mono_path.open("rb") as stream:
        initial = os.fstat(stream.fileno())
        if initial.st_size != 4 * mono_count:
            raise ValueError("mono artifact size does not match complete canonical input")
        for data in iter(lambda: stream.read(1024 * 1024), b""):
            mono_hash.update(data)
            if any(not math.isfinite(x[0]) for x in struct.iter_unpack("<f", data)):
                raise ValueError("mono artifact contains nonfinite samples")
        unchanged(mono_path, stream, initial)
    with ids_path.open("rb") as stream:
        initial = os.fstat(stream.fileno())
        raw = stream.read()
        unchanged(ids_path, stream, initial)
    codes_hash = hashlib.sha256(raw).hexdigest()
    if not raw or len(raw) % 4:
        raise ValueError("semantic artifact must contain aligned int32 codes")
    codes = [x[0] for x in struct.iter_unpack("<i", raw)]
    if len(codes) != token_count_from_canonical(canonical_frames) or any(x < 0 or x >= 32768 for x in codes):
        raise ValueError("semantic artifact has wrong count or out-of-range code")
    with log_path.open("rb") as stream:
        initial = os.fstat(stream.fileno())
        log_bytes = stream.read()
        unchanged(log_path, stream, initial)
    log = log_bytes.decode('utf-8')
    log_hash = hashlib.sha256(log_bytes).hexdigest()
    pattern = r"^QUAL_AUDIO_COVERAGE offset_samples=(\d+) count_samples=(\d+) padded_samples=(\d+) merged_tail=([01]) feature_frames=(\d+)$"
    total_pattern = r"^QUAL_AUDIO_COVERAGE_TOTAL original_samples=(\d+) covered_samples=(\d+) dropped_samples=(\d+) padded_samples=(\d+)$"
    for line in log.splitlines():
        if line.startswith("QUAL_AUDIO_COVERAGE") and not (
                re.fullmatch(pattern, line) or re.fullmatch(total_pattern, line)):
            raise ValueError("malformed reserved native coverage record")
    observed = []
    for match in re.finditer(pattern, log, re.M):
        offset, count, padding, merged, features = map(int, match.groups())
        if padding or features < 1:
            raise ValueError("tokenizer coverage contains padding or empty features")
        observed.append({"offset": offset, "count": count, "mergedTail": bool(merged)})
    if observed != tokenizer_windows(mono_count):
        raise ValueError("tokenizer windows do not exactly match qualified whole-source schedule")
    totals = re.findall(r"^QUAL_AUDIO_COVERAGE_TOTAL original_samples=(\d+) covered_samples=(\d+) dropped_samples=(\d+) padded_samples=(\d+)$", log, re.M)
    if len(totals) != 1 or tuple(map(int, totals[0])) != (mono_count, mono_count, 0, 0):
        raise ValueError("tokenizer totals do not prove complete mono24 coverage")
    return {"evidence": "artifact_bytes_and_native_coverage_logs", "monoSamples24k": mono_count,
            "semanticCodeCount": len(codes), "windows": observed,
            "monoSha256": mono_hash.hexdigest(), "codesSha256": codes_hash,
            "logSha256": log_hash, "paddedMonoSamples": 0, "droppedMonoSamples": 0,
            "canonicalCountRemainderFrames": canonical_frames % 2,
            "originalPcmLosslessClaim": False}


def validate_progression_map(reference, mapping):
    """Bind whole-reference observations to actual per-section control text.

    Evidence hash/IDs are required provenance, NOT proof of correct listening.
    Observations may be uncertain; no BPM, onset, meter, or grid is invented.
    Synthetic unit fixtures are never an artist's progression evidence.
    """
    if mapping.get("schemaVersion") != "serviceroad.experimental.progression-map.v1":
        raise ValueError("unsupported progression map")
    if mapping.get("referenceSha256") != reference.sha256:
        raise ValueError("progression map refers to a different source")
    require_whole_source(reference, mapping.get("referenceRegion"))
    require_sha256(mapping.get("listeningEvidenceSha256"), "listening evidence hash")
    if mapping.get("controlClaim") != "prompt_conditioned_best_effort":
        raise ValueError("timed prompts are not exact rhythm enforcement")
    observations, ids, cursor = mapping.get("observations"), {}, 0
    if not isinstance(observations, list) or not observations:
        raise ValueError("actual whole-source observations are required")
    for observation in observations:
        key = observation.get("id")
        if not isinstance(key, str) or not key or key in ids:
            raise ValueError("observation ID must be unique")
        start = integer(observation.get("startSample"), "reference start")
        end = integer(observation.get("endSample"), "reference end", 1)
        if start != cursor or end <= start or end > reference.sample_count:
            raise ValueError("observations must continuously cover the whole reference")
        if not isinstance(observation.get("evidenceExcerpt"), str) or not observation["evidenceExcerpt"].strip():
            raise ValueError("observation needs its retained listening evidence excerpt")
        if not isinstance(observation.get("uncertainty"), str) or not observation["uncertainty"].strip():
            raise ValueError("observation must preserve listening uncertainty")
        ids[key], cursor = observation, end
    if cursor != reference.sample_count:
        raise ValueError("reference tail is not represented")
    sections, covered, cursor = mapping.get("sections"), set(), 0
    if not isinstance(sections, list) or not sections:
        raise ValueError("no native section controls")
    result = []
    for section in sections:
        start = integer(section.get("startCode"), "output section start")
        end = integer(section.get("endCode"), "output section end", 1)
        if start != cursor or end <= start:
            raise ValueError("new output section code-clock intervals must be contiguous")
        links = section.get("observationIds")
        if not isinstance(links, list) or not links or any(x not in ids for x in links):
            raise ValueError("section refers to absent evidence")
        text = section.get("nativeStyle")
        if not isinstance(text, str) or not text.strip() or len(text.encode("utf-8")) > 4096:
            raise ValueError("section must carry bounded actual native style text")
        if section.get("timingClaim") != "codec_clock_not_exact_musical_onsets":
            raise ValueError("codec boundaries do not certify exact musical timing")
        covered.update(links)
        cursor = end
        result.append({"sectionId": section.get("id"), "maxNewCodes": end - start,
                       "nativeStyle": text, "nativeStyleSha256": hashlib.sha256(text.encode()).hexdigest(),
                       "observationIds": links, "referenceIntervals": [
                           {"startSample": ids[x]["startSample"], "endSample": ids[x]["endSample"]} for x in links]})
    if covered != set(ids):
        raise ValueError("one or more complete-reference observations never reaches a native section")
    return {"evidence": "validated_mapping_not_musical_qualification", "nativeSections": result,
            "outputCodes": cursor, "referenceCoverage": "full_source",
            "newOutputDurationChosenSeparately": True, "rhythmEnforcementQualified": False}


def artifact_publication_preflight(artifacts, max_artifact_bytes=ACCEPTED_ARTIFACT_CAP):
    integer(max_artifact_bytes, "artifact cap", 1)
    failures = []
    for name, size in artifacts.items():
        integer(size, "artifact bytes")
        if size > max_artifact_bytes:
            failures.append({"artifact": name, "byteCount": size, "cap": max_artifact_bytes,
                             "error": "output exceeds the single-Put-Blob artifact cap"})
    return {"canPublishUnderDeclaredCap": not failures, "failures": failures,
            "capMutationApplied": False}
