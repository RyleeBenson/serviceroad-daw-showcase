#!/usr/bin/env python3
"""Versioned observational analysis for an explicitly requested source audition.
No machine musical pass, expected-root coercion, crop, downmix, resampling or loop.
"""
import argparse
import hashlib
import inspect
import json
import math
import os
from pathlib import Path
import resource
import shutil
import signal
import sys
import tempfile
import time
import warnings
import wave

VERSION = 'source-sample-review-analysis-v1'


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def finite(value):
    number = float(value)
    return number if math.isfinite(number) else None


def timeout(_signal, _frame):
    raise TimeoutError('Source observation exceeded its bounded processing time')


def main():
    started = time.monotonic()
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--kind', required=True, choices=('pitched', 'one_shot'))
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024 ** 2, 1536 * 1024 ** 2))
    resource.setrlimit(resource.RLIMIT_CPU, (240, 240))
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(300)
    if not 1 <= args.input.stat().st_size <= 32 * 1024 ** 2:
        raise ValueError('Source PCM exceeds its byte bound')
    source_sha = digest(args.input)
    with wave.open(str(args.input), 'rb') as source:
        rate, channels, frames = source.getframerate(), source.getnchannels(), source.getnframes()
        if not (8000 <= rate <= 96000 and channels in (1, 2) and 1 <= frames <= 30 * rate
                and source.getsampwidth() == 2 and source.getcomptype() == 'NONE'):
            raise ValueError('Use bounded mono or stereo signed16 PCM at its original sample rate')
        raw = source.readframes(frames)
    if len(raw) != frames * channels * 2:
        raise ValueError('Incomplete selected source PCM')
    hop = (rate + 50) // 100
    pitch_frame = max(1024, 2 ** math.ceil(math.log2(2.5 * rate / 32)))
    onset_frame = max(512, 2 ** math.ceil(math.log2(rate * 2048 / 48000)))
    parameters = {'fmin': 32.0, 'fmax': 2000.0, 'sr': rate,
        'frame_length': pitch_frame, 'hop_length': hop,
        'n_thresholds': 100, 'beta_parameters': (2, 18), 'boltzmann_parameter': 2,
        'resolution': .1, 'max_transition_rate': 35.92, 'switch_prob': .01,
        'no_trough_prob': .01, 'center': False, 'pad_mode': 'constant', 'transition_min_prob': 1e-4}
    with tempfile.TemporaryDirectory(prefix='source-review-analysis-', dir='/tmp') as cache:
        for name in ('OPENBLAS_NUM_THREADS', 'OMP_NUM_THREADS', 'MKL_NUM_THREADS',
                     'NUMBA_NUM_THREADS', 'VECLIB_MAXIMUM_THREADS', 'NUMEXPR_NUM_THREADS'):
            os.environ[name] = '1'
        os.environ['NUMBA_CACHE_DIR'] = str(Path(cache) / 'numba')
        os.environ['LIBROSA_CACHE_DIR'] = str(Path(cache) / 'librosa')
        os.environ['LIBROSA_CACHE_LEVEL'] = '0'
        import numpy as np
        import librosa
        if librosa.__version__ != '1.0.0':
            raise ValueError('The reviewed source observation requires installed librosa1.0.0')
        pcm = np.frombuffer(raw, dtype='<i2').reshape(frames, channels).astype(np.float64) / 32768.0
        peak, rms = float(np.max(np.abs(pcm))), float(np.sqrt(np.mean(np.square(pcm))))
        if peak <= 0 or rms < .00001:
            raise ValueError('The selected source is empty or too close to digital silence')
        active = np.flatnonzero(np.max(np.abs(pcm), axis=1) > peak * .001)
        last_active = int(active[-1]) + 1
        envelope = [float(np.sqrt(np.mean(np.square(pcm[i:min(frames, i + hop)])))) for i in range(0, frames, hop)]
        quiet_threshold = max(2 / 32768, max(envelope) * .01)
        quiet_frames = 0
        for i in range(len(envelope) - 1, -1, -1):
            if envelope[i] > quiet_threshold:
                break
            quiet_frames += min(hop, frames - i * hop)
        quiet = {'hopFrames': hop, 'minimumQuietFrames': 8 * hop, 'threshold': quiet_threshold,
                 'quietFramesAtEnd': quiet_frames, 'complete': quiet_frames >= 8 * hop}
        observations, hypotheses = [], []
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            for channel in range(channels):
                values = pcm[:, channel]
                pitch_rows, onset_rows, peaks = [], [], []
                if args.kind == 'pitched' and frames >= pitch_frame:
                    f0, voiced, probability = librosa.pyin(values, fill_na=np.nan, **parameters)
                    if len(f0) != 1 + (frames - pitch_frame) // hop:
                        raise ValueError('Unexpected unpadded pitch geometry')
                    for i in range(len(f0)):
                        hz = finite(f0[i])
                        midi = None if hz is None else 69 + 12 * math.log2(hz / 440)
                        pitch_rows.append([i * hop, i * hop + pitch_frame, hz, midi,
                                           bool(voiced[i]), finite(probability[i])])
                        if bool(voiced[i]) and midi is not None:
                            hypotheses.append(midi)
                if frames >= onset_frame:
                    mel = librosa.feature.melspectrogram(y=values, sr=rate,
                        n_fft=onset_frame, hop_length=hop, win_length=onset_frame,
                        window='hann', center=False, power=2, n_mels=128,
                        fmin=0, fmax=rate / 2, htk=False, norm='slaney')
                    log_mel = librosa.power_to_db(mel, ref=1, amin=1e-10, top_db=80)
                    flux = librosa.onset.onset_strength(S=log_mel, sr=rate,
                        n_fft=onset_frame, hop_length=hop, lag=1, max_size=1,
                        detrend=False, center=False, aggregate=np.mean)
                    if len(flux) != 1 + (frames - onset_frame) // hop:
                        raise ValueError('Unexpected unpadded spectral geometry')
                    peaks = [int(i) for i in librosa.onset.onset_detect(onset_envelope=flux.copy(),
                        sr=rate, hop_length=hop, backtrack=False, normalize=True,
                        sparse=True, units='frames')]
                    peak_set = set(peaks)
                    for i, value in enumerate(flux):
                        onset_rows.append([i * hop, i * hop + onset_frame, max(0, (i - 1) * hop),
                                           finite(value), i in peak_set, i > 0])
                observations.append({'channelIndex': channel, 'pitchFrames': pitch_rows,
                    'spectralOnsetFrames': onset_rows, 'spectralPeakIndices': peaks,
                    'uncoveredPitchTail': [pitch_rows[-1][1] if pitch_rows else 0, frames],
                    'uncoveredSpectralTail': [onset_rows[-1][1] if onset_rows else 0, frames]})
            warning_rows = [{'category': w.category.__name__, 'message': str(w.message)} for w in caught]
        root = None
        if hypotheses:
            midi = float(np.median(hypotheses))
            nearest = math.floor(midi + .5)
            if not 0 <= nearest <= 127:
                raise ValueError('Observed root hypothesis lies outside MIDI bounds')
            root = {'method': 'librosa_pyin_v1', 'aggregation': 'median_all_voiced_frames_all_channels',
                    'midiNearest': nearest, 'cents': (midi - nearest) * 100,
                    'hz': 440 * 2 ** ((midi - 69) / 12), 'confirmed': False}
        modules = []
        for function in (librosa.pyin, librosa.onset.onset_strength, librosa.onset.onset_detect):
            module_path = inspect.getsourcefile(function)
            modules.append({'function': function.__module__ + '.' + function.__name__,
                            'sha256': digest(module_path)})
        # Byte-copy the entire selected decoded WAV. The original Asset remains untouched.
        with args.input.open('rb') as source, args.output.open('xb') as output:
            shutil.copyfileobj(source, output)
        if digest(args.input) != source_sha or digest(args.output) != source_sha:
            raise ValueError('The complete selected source PCM changed')
        result = {'version': VERSION, 'status': 'analysis_uncertain', 'kind': args.kind, 'algorithmSha256': digest(__file__),
            'decodedInputSha256': source_sha, 'analysisInputSha256': source_sha,
            'sampleRateHz': rate, 'channels': channels, 'sampleCount': frames, 'selectedFrameCount': frames,
            'trimStartFrame': 0, 'peak': peak, 'rms': rms,
            'attackOffsetFrames': 0, 'attackOffsetMeaning': 'unchanged_selected_playback_origin_not_acoustic_attack',
            'firstActiveFrame': int(active[0]), 'lastActiveFrame': last_active, 'rootHypothesis': root, 'quietClosure': quiet,
            'isolationVerified': False, 'acousticAttackAlignmentVerified': False,
            'musicalAcceptance': 'unreviewed', 'naturalEndingVerified': False,
            'library': {'name': 'librosa', 'version': librosa.__version__, 'numpyVersion': np.__version__,
                'pythonVersion': sys.version.split()[0], 'modules': modules},
            'parameters': {'pyin': {**parameters, 'fill_na': 'NaN serialized as null'},
                'pitchFrameCyclesAtFmin': pitch_frame * 32 / rate,
                'input': 'all channels separately; original rate; signed16 divided by32768',
                'spectralOnset': {'n_fft': onset_frame, 'hop_length': hop, 'center': False,
                    'window': 'hann', 'n_mels': 128, 'fmin': 0, 'fmax': rate / 2,
                    'htk': False, 'norm': 'slaney', 'power': 2, 'lag': 1, 'max_size': 1,
                    'detrend': False, 'aggregate': 'mean', 'peakPicker': 'librosa1.0.0 defaults',
                    'powerToDb': {'ref': 1, 'amin': 1e-10, 'top_db': 80}}},
            'observations': {'pitchColumns': ['startFrame', 'endFrame', 'f0Hz', 'midi', 'voicedFlag', 'voicedProbability'],
                'spectralColumns': ['startFrame', 'endFrame', 'comparisonStartFrame', 'rawFlux', 'detectedPeak', 'hasPriorWindow'],
                'channels': observations, 'rmsEnvelope': [[i * hop, min(frames, (i + 1) * hop), energy] for i, energy in enumerate(envelope)]},
            'uncertainty': ['pitch_mapping_is_hypothesis', 'voicing_probability_is_not_pitch_correctness',
                'viterbi_continuity_is_not_stability_proof', 'spectral_peaks_are_not_note_retriggers',
                'initial_attack_has_no_prior_spectral_window', 'no_isolation_or_musical_acceptance'],
            'warnings': warning_rows, 'resources': {'elapsedSeconds': time.monotonic() - started,
                'peakResidentKiB': resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                'addressSpaceBytes': 1536 * 1024 ** 2, 'cpuSeconds': 240, 'wallSeconds': 300}}
        encoded = json.dumps(result, separators=(',', ':'), sort_keys=True, allow_nan=False)
        if len(encoded.encode()) > 8 * 1024 ** 2:
            raise ValueError('Source observation receipt exceeds its bound')
        print(encoded)
    signal.alarm(0)


if __name__ == '__main__':
    main()
