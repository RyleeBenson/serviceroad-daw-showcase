#!/bin/sh
set -eu
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT HUP INT TERM
ffmpeg -hide_banner -loglevel error -f lavfi -i sine=frequency=440:duration=0.1 "$work/smoke.wav"
ffprobe -v error -show_entries stream=sample_rate,channels "$work/smoke.wav"
"${CONTROL_REFERENCE_ANALYSIS_PYTHON:?Explicit Python runtime required}" - <<'PY'
import sys
import librosa
import numpy
import fitz
assert sys.version_info >= (3, 12)
assert librosa.__version__ == '1.0.0'
print('CPU audio binaries and Python imports passed')
PY
# Synthetic analysis imports shared configuration but is not a production API
# startup/authentication check. Scope local-only settings to this one child; keep
# the image's NODE_ENV=production and runtime fail-closed requirements untouched.
NODE_ENV=test CONTROL_RUNTIME_MODE=development CONTROL_PROVIDER_DISPATCH_ENABLED=false \
  CONTROL_API_HOST=127.0.0.1 CONTROL_WORKER_HOST=127.0.0.1 \
  node "$(dirname "$0")/reference-analysis-smoke.mjs"
# The production-image libc must resolve the pinned native sampler, too.
# This smoke uses a tiny synthetic asset and does not enable sampled dispatch.
"${CONTROL_REFERENCE_ANALYSIS_PYTHON:?Explicit Python runtime required}" "$(dirname "$0")/sfizz-runtime-smoke.py"
