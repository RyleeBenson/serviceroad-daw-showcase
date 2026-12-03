#!/bin/sh
# Startup prerequisites only. No product fixture, audio rendering or external request.
set -eu
node --check src/api.mjs
node --check src/worker.mjs
ffmpeg -version >/dev/null
ffprobe -version >/dev/null
"${CONTROL_REFERENCE_ANALYSIS_PYTHON:?Explicit Python runtime required}" - <<'PYREADY'
import ctypes, os, sys
import librosa, numpy, fitz
assert sys.version_info >= (3, 12)
assert librosa.__version__ == '1.0.0'
ctypes.CDLL(os.environ['CONTROL_SFIZZ_LIBRARY_PATH'])
print('CPU binaries, imports and native library loadable; no product/audio qualification')
PYREADY
