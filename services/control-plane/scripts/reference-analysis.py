#!/usr/bin/env python3
"""Local, advisory audio-reference features. This script never transcribes notes or lyrics."""

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path


def finite_round(value, digits=6):
    number = float(value)
    return round(number, digits) if math.isfinite(number) else None


def digest(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def confidence(value):
    score = max(0.0, min(1.0, float(value)))
    label = 'low' if score < 0.35 else 'medium' if score < 0.7 else 'high'
    return {'score': finite_round(score), 'label': label, 'calibrated': False}


def analyze(args):
    import librosa
    import numpy as np

    if librosa.__version__ != '1.0.0':
        raise RuntimeError(f'librosa 1.0.0 is required; found {librosa.__version__}.')
    actual_slice_sha = digest(args.input)
    if actual_slice_sha != args.slice_sha256:
        raise RuntimeError('Decoded slice SHA-256 does not match the caller evidence.')

    y, sample_rate = librosa.load(args.input, sr=22050, mono=True)
    if sample_rate != 22050:
        raise RuntimeError(f'Expected 22050 Hz decoded analysis input; found {sample_rate} Hz.')
    if y.size < 1 or not np.all(np.isfinite(y)):
        raise RuntimeError('Decoded audio is empty or contains non-finite samples.')

    hop_length = 512
    duration_seconds = float(y.size) / float(sample_rate)
    onset_envelope = librosa.onset.onset_strength(y=y, sr=sample_rate, hop_length=hop_length)
    onset_frames = librosa.onset.onset_detect(
        onset_envelope=onset_envelope,
        sr=sample_rate,
        hop_length=hop_length,
        units='frames',
        backtrack=False,
    )
    tempo_array, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_envelope,
        sr=sample_rate,
        hop_length=hop_length,
        units='frames',
        trim=False,
    )
    tempo_values = np.asarray(tempo_array).reshape(-1)
    tempo_bpm = float(tempo_values[0]) if tempo_values.size and np.isfinite(tempo_values[0]) else 0.0
    beat_frames = np.asarray(beat_frames, dtype=np.int64)
    onset_frames = np.asarray(onset_frames, dtype=np.int64)

    intervals = np.diff(beat_frames).astype(float) * hop_length / sample_rate
    interval_cv = float(np.std(intervals) / np.mean(intervals)) if intervals.size and np.mean(intervals) > 0 else None
    onset_mean = float(np.mean(onset_envelope)) if onset_envelope.size else 0.0
    beat_strength = 0.0
    if beat_frames.size and onset_envelope.size:
        valid = beat_frames[(beat_frames >= 0) & (beat_frames < onset_envelope.size)]
        if valid.size:
            beat_strength = float(np.mean(onset_envelope[valid])) / max(onset_mean, 1e-8)
    if tempo_bpm > 0 and beat_frames.size >= 3:
        regularity = 1.0 / (1.0 + max(0.0, interval_cv or 0.0))
        contrast = max(0.0, min(1.0, (beat_strength - 0.5) / 2.0))
        tempo_confidence = confidence(regularity * (0.35 + 0.65 * contrast))
    else:
        tempo_confidence = confidence(0.0)

    chroma = librosa.feature.chroma_stft(y=y, sr=sample_rate, hop_length=hop_length)
    chroma_mean = np.mean(chroma, axis=1) if chroma.size else np.zeros(12)
    chroma_sum = float(np.sum(chroma_mean))
    if chroma_sum > 0:
        salience = chroma_mean / chroma_sum
        entropy = -float(np.sum([p * math.log(p, 2) for p in salience if p > 0])) / math.log(12, 2)
    else:
        salience = np.zeros(12)
        entropy = 1.0

    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop_length).reshape(-1)
    energy = {
        'frameCount': int(rms.size),
        'rmsPercentiles': {
            'p10': finite_round(np.percentile(rms, 10)) if rms.size else None,
            'p50': finite_round(np.percentile(rms, 50)) if rms.size else None,
            'p90': finite_round(np.percentile(rms, 90)) if rms.size else None,
        },
        'meanRms': finite_round(np.mean(rms)) if rms.size else None,
    }
    pc_names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
    max_points = 5000
    onset_records = [
        {'frame': int(frame), 'sourceOffsetSeconds': finite_round(args.source_offset_seconds + (int(frame) * hop_length / sample_rate))}
        for frame in onset_frames[:max_points]
    ]
    beat_records = [
        {'frame': int(frame), 'sourceOffsetSeconds': finite_round(args.source_offset_seconds + (int(frame) * hop_length / sample_rate))}
        for frame in beat_frames[:max_points]
    ]
    warnings = []
    if duration_seconds < 3.0:
        warnings.append({'code': 'short_audio', 'message': 'Clip is short; beat and chroma summaries may be unstable.'})
    if tempo_bpm <= 0 or beat_frames.size < 3:
        warnings.append({'code': 'insufficient_beat_evidence', 'message': 'No stable beat estimate was available.'})
    if onset_frames.size == 0:
        warnings.append({'code': 'no_onsets_detected', 'message': 'No onset peaks were detected by this feature pass.'})
    if len(onset_frames) > max_points or len(beat_frames) > max_points:
        warnings.append({'code': 'event_list_truncated', 'message': f'Onset and beat lists are each capped at {max_points} entries.'})
    if chroma_sum <= 1e-8:
        warnings.append({'code': 'weak_chroma_evidence', 'message': 'Pitch-class salience is too weak for useful tonal guidance.'})

    return {
        'schemaVersion': 1,
        'kind': 'audio_feature_guidance',
        'analysisVersion': 'service-road-librosa-reference-v1',
        'library': {'name': 'librosa', 'version': librosa.__version__},
        'analysisInputSha256': actual_slice_sha,
        'sourceSha256': args.source_sha256,
        'sourceSelection': {
            'startSample': args.source_start_sample,
            'endSample': args.source_end_sample,
            'sampleRateHz': args.source_sample_rate_hz,
            'sourceOffsetSeconds': finite_round(args.source_offset_seconds),
        },
        'analysisAudio': {
            'sampleRateHz': int(sample_rate),
            'sampleCount': int(y.size),
            'durationSeconds': finite_round(duration_seconds),
            'monoDownmix': True,
            'hopLengthSamples': hop_length,
        },
        'tempoGuidance': {
            'estimatedQuarterBpm': finite_round(tempo_bpm) if tempo_bpm > 0 else None,
            'beatTimes': beat_records,
            'interBeatIntervalCoefficientOfVariation': finite_round(interval_cv) if interval_cv is not None else None,
            'onsetContrastRatio': finite_round(beat_strength),
            'uncertainty': tempo_confidence,
            'interpretation': 'Heuristic beat-tracker guidance only; tempo and beats are not confirmed transcription.',
        },
        'onsetGuidance': {
            'times': onset_records,
            'densityPerSecond': finite_round(len(onset_frames) / duration_seconds) if duration_seconds > 0 else 0.0,
            'interpretation': 'Detected onset peaks; they are not note boundaries or a drum transcription.',
        },
        'chromaGuidance': {
            'pitchClasses': [{'name': name, 'salience': finite_round(value)} for name, value in zip(pc_names, salience)],
            'normalizedEntropy': finite_round(entropy),
            'ambiguity': 'high' if entropy >= 0.82 else 'medium' if entropy >= 0.55 else 'lower',
            'interpretation': 'Average pitch-class salience; no key, chord, or melody is asserted.',
        },
        'energyGuidance': energy,
        'warnings': warnings,
        'reviewState': 'needs_review',
        'claims': {
            'exactSourcePreserved': True,
            'sourceWasModified': False,
            'transcribedNotes': False,
            'transcribedLyrics': False,
            'inferredKey': False,
            'humanMusicalReviewRecorded': False,
        },
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--source-sha256', required=True)
    parser.add_argument('--slice-sha256', required=True)
    parser.add_argument('--source-start-sample', required=True, type=int)
    parser.add_argument('--source-end-sample', required=True, type=int)
    parser.add_argument('--source-sample-rate-hz', required=True, type=int)
    parser.add_argument('--source-offset-seconds', required=True, type=float)
    args = parser.parse_args()
    if not args.input.is_file():
        parser.error('--input must be an existing decoded temporary WAV file.')
    if not all(len(value) == 64 and all(ch in '0123456789abcdefABCDEF' for ch in value) for value in [args.source_sha256, args.slice_sha256]):
        parser.error('source and slice SHA-256 values must contain 64 hexadecimal characters.')
    if args.source_start_sample < 0 or args.source_end_sample <= args.source_start_sample or args.source_sample_rate_hz < 1:
        parser.error('source sample bounds and sample rate are invalid.')
    try:
        result = analyze(args)
        sys.stdout.write(json.dumps(result, separators=(',', ':'), allow_nan=False))
    except Exception as error:  # Preserve a machine-readable error at the caller boundary.
        sys.stderr.write(f'{type(error).__name__}: {error}\n')
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
