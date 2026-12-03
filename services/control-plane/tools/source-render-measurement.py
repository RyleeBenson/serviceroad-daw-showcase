#!/usr/bin/env python3
"""Bounded read-only envelope evidence for one exact prepared PCM16 sample.
No classification, source isolation, attack removal or acceptance is claimed.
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


def measure(source):
    if source.stat().st_size > 32 * 1024 * 1024:
        raise ValueError('The source exceeds the prepared-sample bound')
    with wave.open(str(source), 'rb') as wav:
        rate, channels, count = wav.getframerate(), wav.getnchannels(), wav.getnframes()
        if wav.getsampwidth() != 2 or wav.getcomptype() != 'NONE' or channels not in (1, 2) or not 8000 <= rate <= 96000 or not 0 < count <= rate * 30:
            raise ValueError('Expected bounded mono/stereo PCM16 sample')
        raw = wav.readframes(count)
    if len(raw) != count * channels * 2:
        raise ValueError('Incomplete sample')
    pcm = array('h', raw)
    if sys.byteorder != 'little':
        pcm.byteswap()
    hop = max(1, math.floor(rate * .01 + .5))
    envelope = []
    for start in range(0, count, hop):
        block = pcm[start * channels:min(count, start + hop) * channels]
        envelope.append(math.sqrt(statistics.fmean((v / 32768) ** 2 for v in block)))
    peak = max(abs(v) for v in pcm) / 32768
    maximum = max(envelope)
    threshold = max(2 / 32768, maximum * .1)
    body = [i for i, value in enumerate(envelope) if value > threshold]
    if not body:
        raise ValueError('No measurable useful source body; choose a stronger source')
    # Conservative uncalibrated noise-floor observation, not a denoiser or SNR certificate.
    floor = sorted(envelope)[min(len(envelope) - 1, math.floor(len(envelope) * .2))]
    return {'version': 'source-render-measurement-v1', 'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'algorithmSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'sampleRateHz': rate, 'channels': channels, 'sampleCount': count, 'hopFrames': hop,
            'peak': peak, 'rms': math.sqrt(statistics.fmean((v / 32768) ** 2 for v in pcm)),
            'maximumBlockRms': maximum, 'bodyThreshold': threshold, 'bodyStartFrame': body[0] * hop,
            'bodyEndFrame': min(count, (body[-1] + 1) * hop), 'noiseFloorEstimate': floor,
            'clippedFraction': sum(abs(v) >= 32760 for v in pcm) / len(pcm),
            'timingPrecision': '10ms_rms_blocks_not_acoustic_attack', 'musicalAcceptance': 'unreviewed'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    args = parser.parse_args()
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
    print(json.dumps(measure(args.input), sort_keys=True, separators=(',', ':'), allow_nan=False))
