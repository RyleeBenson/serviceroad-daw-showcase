#!/usr/bin/env python3
"""Bounded PCM16 source-sample evidence, using only the Python standard library.

This is an uncertain single-event/pitch estimate, not stem separation, note
transcription, an instrument classifier, or an artist-acceptance test. Explicit
regions retain their whole tail. Legacy generated selection requires a complete
quiet-bounded event. Versioned pitched gates can retain the original final
onset-to-EOF interval with separate release bounds; no sustain loop is invented.
"""
import argparse
from array import array
import hashlib
import json
import math
from pathlib import Path
import resource
import statistics
import sys
import wave

VERSION = 'bounded-pcm-source-sample-v1'
SELECTION_VERSION = 'quiet-bounded-source-event-v1'
PITCHED_SELECTION_VERSION = 'pitched-gated-source-event-v2'
MAX_BYTES = 32 * 1024 * 1024


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def rounded(value):
    if not math.isfinite(value):
        raise ValueError('Non-finite PCM feature')
    return round(value, 8)


def pitch_window(values, rate):
    """YIN-style cumulative difference candidate; confidence is uncalibrated."""
    center = statistics.fmean(values)
    data = [value - center for value in values]
    if statistics.fmean(value * value for value in data) < 1e-9:
        return None
    lo, hi = max(2, int(rate / 2000)), min(int(rate / 32), len(data) // 3)
    if hi <= lo:
        return None
    width = len(data) - hi
    differences = [0.0] * (hi + 1)
    cumulative = 0.0
    for lag in range(1, hi + 1):
        difference = sum((data[i] - data[i + lag]) ** 2 for i in range(width))
        cumulative += difference
        differences[lag] = difference * lag / cumulative if cumulative > 1e-20 else 1.0
    candidates = [lag for lag in range(lo, hi) if differences[lag] < 0.2
                  and differences[lag] <= differences[lag - 1]
                  and differences[lag] <= differences[lag + 1]]
    lag = candidates[0] if candidates else min(range(lo, hi + 1), key=lambda n: differences[n])
    confidence = max(0.0, min(1.0, 1.0 - differences[lag]))
    if confidence < 0.6:
        return None
    refined = float(lag)
    if lo < lag < hi:
        left, middle, right = differences[lag - 1:lag + 2]
        denominator = left - 2 * middle + right
        if abs(denominator) > 1e-15:
            refined += max(-0.5, min(0.5, 0.5 * (left - right) / denominator))
    hz = rate / refined
    midi = 69 + 12 * math.log2(hz / 440)
    return {'midi': midi, 'hz': hz, 'confidence': confidence}


def estimate_pitch(mono, rate, start, end):
    # Box-averaging is an inexpensive low-pass before decimation. These features
    # remain advisory, particularly for noisy, polyphonic or high-register input.
    stride = max(1, math.ceil(rate / 8000))
    values = [statistics.fmean(mono[i:i + stride]) for i in range(start, end, stride)]
    analysis_rate = rate / stride
    window = 1024
    if len(values) < window:
        return {'status': 'unavailable', 'reason': 'insufficient_stable_audio', 'confidence': 0,
                'voicedFraction': 0, 'spreadCents': None, 'midiNearest': None, 'cents': None}
    windows = min(16, max(1, len(values) // (window // 2)))
    offsets = sorted(set(round(i * (len(values) - window) / max(1, windows - 1)) for i in range(windows)))
    observations = [pitch_window(values[offset:offset + window], analysis_rate) for offset in offsets]
    valid = [value for value in observations if value]
    if not valid:
        return {'status': 'unavailable', 'reason': 'no_stable_pitch_candidate', 'confidence': 0,
                'voicedFraction': 0, 'spreadCents': None, 'midiNearest': None, 'cents': None}
    midpoint = statistics.median(value['midi'] for value in valid)
    spread = statistics.median(abs(value['midi'] - midpoint) * 100 for value in valid)
    nearest = math.floor(midpoint + 0.5)
    return {'status': 'estimated', 'reason': None, 'method': 'bounded_yin_style_difference',
            'frequencyHz': rounded(440 * 2 ** ((midpoint - 69) / 12)), 'midiNearest': nearest,
            'cents': rounded(100 * (midpoint - nearest)),
            'confidence': rounded(statistics.median(value['confidence'] for value in valid)),
            'voicedFraction': rounded(len(valid) / len(observations)), 'spreadCents': rounded(spread),
            'windows': len(observations), 'voicedWindows': len(valid), 'calibrated': False,
            'maximumDeviationCents': rounded(max(abs(value['midi'] - midpoint) * 100 for value in valid)),
            'minimumConfidence': rounded(min(value['confidence'] for value in valid)),
            'analysisSampleRateHz': rounded(analysis_rate), 'frequencySearchHz': [32, 2000]}


def event_features(pcm, channels, rate):
    frames = len(pcm) // channels
    energies = [sum(pcm[index] ** 2 for index in range(channel, len(pcm), channels)) for channel in range(channels)]
    pitch_channel = max(range(channels), key=lambda channel: energies[channel])
    mono = [pcm[index] / 32768 for index in range(pitch_channel, len(pcm), channels)]
    hop = max(1, round(rate * 0.01))
    envelope = [math.sqrt(statistics.fmean(value * value for value in mono[i:i + hop])) for i in range(0, frames, hop)]
    maximum = max(envelope)
    attacks, previous = [], 0.0
    for index, energy in enumerate(envelope):
        if energy >= maximum * 0.15 and energy - previous >= maximum * 0.12 and (not attacks or index - attacks[-1] >= 3):
            attacks.append(index)
        previous = energy
    peak = max(abs(value) for value in pcm)
    threshold = max(1, peak * 0.001)
    active = [max(abs(pcm[frame * channels + channel]) for channel in range(channels)) > threshold for frame in range(frames)]
    if not any(active):
        return None
    first = next(index for index, value in enumerate(active) if value)
    last = frames - next(index for index, value in enumerate(reversed(active)) if value)
    return {'pitchChannel': pitch_channel, 'pitch': estimate_pitch(mono, rate, first, last),
            'attackCountEstimate': len(attacks), 'firstActiveFrame': first, 'lastActiveFrame': last,
            'peakEnvelopeFrame': envelope.index(maximum) * hop,
            'peak': rounded(peak / 32768), 'rms': rounded(math.sqrt(statistics.fmean((value / 32768) ** 2 for value in pcm)))}


def select_event(pcm, channels, rate, mapping, selection_policy=SELECTION_VERSION):
    """Select an intact event under the explicitly bound ending policy.

    A continuous riff is never chopped into arbitrary durations. Pitch features
    cannot establish instrument isolation, even when a periodic event passes.
    """
    gated = selection_policy == PITCHED_SELECTION_VERSION
    if selection_policy not in (SELECTION_VERSION, PITCHED_SELECTION_VERSION) or gated and mapping['kind'] != 'pitched':
        raise ValueError('The selected source policy does not support this mapping')
    frames, hop = len(pcm) // channels, max(1, round(rate * 0.01))
    envelope = []
    for start in range(0, frames, hop):
        block = pcm[start * channels:min(frames, start + hop) * channels]
        envelope.append(math.sqrt(statistics.fmean((value / 32768) ** 2 for value in block)))
    maximum = max(envelope)
    threshold = max(2 / 32768, maximum * 0.01)
    evidence = {'version': selection_policy, 'policy': 'automatic_generated_pitched_gate' if gated else 'automatic_generated_single_event',
                'status': 'unsupported', 'sourceFrameCount': frames, 'sampleRateHz': rate,
                'quietRmsThreshold': rounded(threshold), 'quietBoundaryFrames': hop * 8,
                'attackSeparationFrames': hop * 3,
                'ranking': 'longest_usable_event_then_earliest_source_frame', 'candidateLimit': 8,
                'isolationVerified': False, 'musicalAcceptance': 'unreviewed', 'candidates': [], 'chosen': None}
    if gated:
        evidence.update(playbackMode='pitched_gate_no_loop', releaseSeconds=0.005,
                        originalOnsetPreserved=True, naturalEndingVerified=False)
    if maximum < 0.00001:
        evidence['reason'] = 'silent_or_near_silent_source'
        return evidence
    # Eight quiet blocks close an event. Legacy/one-shot admission requires
    # this natural close. Pitched-gated v2 may retain the final original onset
    # through active EOF, with no invented natural release or sustain loop.
    ranges, start, quiet = [], None, 0
    for index, energy in enumerate(envelope):
        if energy > threshold:
            if start is None:
                start = max(0, index * hop - math.ceil(rate * 0.002))
            quiet = 0
        elif start is not None:
            quiet += 1
            if quiet >= 8 and (index + 1) * hop <= frames:
                ranges.append((start, min(frames, (index + 1) * hop)))
                start, quiet = None, 0
    evidence['incompleteFinalEvent'] = start is not None
    evidence['completeEventCount'] = len(ranges)
    if gated and start is not None:
        ranges.append((start, frames))
    # Rank complete intervals or the intact final onset-to-EOF interval. Never
    # cut a longer event to fit, or select a periodic interior without its onset.
    ranges.sort(key=lambda item: (-(item[1] - item[0]), item[0]))
    evidence['unexaminedEventCount'] = max(0, len(ranges) - 8)
    for start, end in ranges[:8]:
        candidate = {'startFrame': start, 'endFrame': end, 'eligible': False, 'reasons': []}
        if gated:
            candidate['endBoundary'] = 'active_eof' if end == frames and evidence['incompleteFinalEvent'] else 'quiet_closed'
        duration = (end - start) / rate
        if duration < (0.16 if mapping['kind'] == 'pitched' else 0.015) or duration > (10 if mapping['kind'] == 'pitched' else 5):
            candidate['reasons'].append('pitched_interval_duration_outside_bound' if gated else 'complete_event_duration_outside_bound')
        else:
            features = event_features(pcm[start * channels:end * channels], channels, rate)
            candidate['features'] = features
            if not features or features['rms'] < 0.00001:
                candidate['reasons'].append('silent_or_near_silent_event')
            else:
                if features['attackCountEstimate'] != 1:
                    candidate['reasons'].append('not_one_measured_attack')
                pitch = features['pitch']
                if mapping['kind'] == 'pitched':
                    if (pitch['status'] != 'estimated' or pitch.get('voicedFraction', 0) < 0.9
                            or pitch.get('minimumConfidence', 0) < 0.85
                            or pitch.get('maximumDeviationCents', 12000) > 35):
                        candidate['reasons'].append('pitch_not_consistently_stable')
                    elif any(abs(note - pitch['midiNearest']) > mapping['maxTransposeSemitones'] for note in mapping['supportedMidiNotes']):
                        candidate['reasons'].append('measured_root_outside_requested_mapping')
                else:
                    active_duration = features['lastActiveFrame'] - features['firstActiveFrame']
                    if features['peakEnvelopeFrame'] - features['firstActiveFrame'] > max(rate * 0.08, active_duration * 0.2):
                        candidate['reasons'].append('no_early_single_hit_peak')
                    if (pitch['status'] == 'estimated' and pitch.get('voicedFraction', 0) >= 0.6
                            and pitch.get('maximumDeviationCents', 12000) > 100):
                        candidate['reasons'].append('changing_pitched_material_is_not_one_hit')
        candidate['eligible'] = not candidate['reasons']
        evidence['candidates'].append(candidate)
    eligible = [candidate for candidate in evidence['candidates'] if candidate['eligible']]
    if eligible:
        chosen = eligible[0]
        evidence.update(status='selected', reason=None, chosen={'startFrame': chosen['startFrame'], 'endFrame': chosen['endFrame'],
                        **({'endBoundary': chosen['endBoundary']} if gated else {})})
    else:
        evidence['reason'] = ('no_stable_pitched_gate_interval' if gated else 'no_complete_stable_single_event') if ranges else 'no_quiet_bounded_single_event'
    return evidence


def analyze(input_path, output_path, mapping=None, selection_policy=SELECTION_VERSION):
    if input_path.stat().st_size > MAX_BYTES:
        raise ValueError('Selected PCM input exceeds the source-sample bound')
    with wave.open(str(input_path), 'rb') as source:
        rate, channels, frames = source.getframerate(), source.getnchannels(), source.getnframes()
        if source.getcomptype() != 'NONE' or source.getsampwidth() != 2:
            raise ValueError('Expected explicit PCM16 WAV analysis input')
        if not 8000 <= rate <= 96000 or channels not in (1, 2) or not 0 < frames <= rate * 30:
            raise ValueError('Unsupported or empty selected PCM format')
        raw = source.readframes(frames)
        if len(raw) != frames * channels * 2:
            raise ValueError('Truncated selected PCM input')
    pcm = array('h', raw)
    if sys.byteorder != 'little':
        pcm.byteswap()
    selected_frame_count, crop_start, crop_end = frames, 0, frames
    selection_evidence = select_event(pcm, channels, rate, mapping, selection_policy) if mapping else None
    if selection_evidence and selection_evidence['status'] != 'selected':
        return {'version': VERSION, 'status': 'unsupported', 'decodedInputSha256': digest(input_path),
                'selectedFrameCount': frames, 'sampleRateHz': rate, 'channels': channels,
                'selectionEvidence': selection_evidence}
    if selection_evidence:
        crop_start, crop_end = selection_evidence['chosen']['startFrame'], selection_evidence['chosen']['endFrame']
        pcm = pcm[crop_start * channels:crop_end * channels]
        frames = crop_end - crop_start
    peak_integer = max(abs(value) for value in pcm)
    rms = math.sqrt(statistics.fmean((value / 32768) ** 2 for value in pcm))
    if peak_integer == 0 or rms < 0.00001:
        raise ValueError('Selected PCM is silent or too close to digital silence')
    threshold = max(1, peak_integer * 0.001)
    active = [max(abs(pcm[frame * channels + channel]) for channel in range(channels)) > threshold for frame in range(frames)]
    first_active = next(index for index, value in enumerate(active) if value)
    last_active = frames - next(index for index, value in enumerate(reversed(active)) if value)
    trim_start = max(0, first_active - math.ceil(rate * 0.002))
    selected = pcm[trim_start * channels:]
    # Pitch uses the strongest-energy channel. A stereo antiphase sound is not
    # misclassified as silence through an implicit mono downmix.
    energies = [sum(pcm[index] ** 2 for index in range(channel, len(pcm), channels)) for channel in range(channels)]
    pitch_channel = max(range(channels), key=lambda channel: energies[channel])
    mono = [pcm[index] / 32768 for index in range(pitch_channel, len(pcm), channels)]
    hop = max(1, round(rate * 0.01))
    envelope = [math.sqrt(statistics.fmean(value * value for value in mono[i:i + hop])) for i in range(0, frames, hop)]
    maximum = max(envelope)
    attacks = []
    previous = 0.0
    for index, energy in enumerate(envelope):
        if energy >= maximum * 0.15 and energy - previous >= maximum * 0.12 and (not attacks or index - attacks[-1] >= 8):
            attacks.append(index)
        previous = energy
    pitch = estimate_pitch(mono, rate, first_active, last_active)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open('xb') as stream:
        with wave.open(stream, 'wb') as output:
            output.setnchannels(channels)
            output.setsampwidth(2)
            output.setframerate(rate)
            if sys.byteorder != 'little':
                selected.byteswap()
            output.writeframes(selected.tobytes())
    clipped = sum(abs(value) >= 32760 for value in pcm) / len(pcm)
    warnings = ['Single-event, pitch and onset estimates are heuristic and uncalibrated; instrument isolation is not established.',
                'The source is decoded to PCM16 for this reversible sample derivative. Original bytes remain unchanged.',
                'No sustain loop, additional velocity layer, round robin, new articulation or multisample is inferred.']
    if selection_policy == PITCHED_SELECTION_VERSION and selection_evidence:
        warnings.append('This pitched interval is note-gated. Its natural ending is not verified; every transposed gate and release must finish before source EOF.')
    if clipped > 0:
        warnings.append('The selected PCM contains full-scale samples; distortion may be intentional and requires listening.')
    if len(attacks) > 1:
        warnings.append('Multiple possible attacks were measured; do not admit this region as a single-event profile.')
    return {'version': VERSION, 'decodedInputSha256': digest(input_path), 'analysisInputSha256': digest(output_path),
            'sampleRateHz': rate, 'channels': channels, 'sampleCount': frames - trim_start,
            'selectedFrameCount': selected_frame_count, 'trimStartFrame': trim_start,
            **({'cropStartFrame': crop_start, 'cropEndFrame': crop_end, 'selectionEvidence': selection_evidence} if selection_evidence else {}),
            'attackOffsetFrames': first_active - trim_start, 'lastActiveFrame': last_active - trim_start,
            'attackCountEstimate': len(attacks), 'peak': rounded(peak_integer / 32768), 'rms': rounded(rms),
            'clippedFraction': rounded(clipped), 'pitchChannel': pitch_channel, 'pitch': pitch,
            'isolationVerified': False, 'acousticAttackAlignmentVerified': False, 'musicalAcceptance': 'unreviewed',
            'warnings': warnings}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--automatic-mapping', default=None)
    parser.add_argument('--selection-policy', default=SELECTION_VERSION, choices=(SELECTION_VERSION, PITCHED_SELECTION_VERSION))
    args = parser.parse_args()
    try:
        # This child only; not host-wide settings. Keep analysis in the existing
        # worker allocation, with bounded memory, CPU and output file size.
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
        resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_BYTES, MAX_BYTES))
        mapping = json.loads(args.automatic_mapping) if args.automatic_mapping else None
        if mapping and mapping.get('kind') not in ('pitched', 'one_shot'):
            raise ValueError('Unsupported automatic sample mapping')
        if args.selection_policy != SELECTION_VERSION and not mapping:
            raise ValueError('A versioned automatic policy requires an automatic mapping')
        result = analyze(args.input, args.output, mapping, args.selection_policy)
        print(json.dumps(result, sort_keys=True, separators=(',', ':'), allow_nan=False))
        return 0
    except Exception as error:
        print(f'{type(error).__name__}: {error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
