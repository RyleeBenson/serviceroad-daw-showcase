#!/usr/bin/env bash
# Reuse working runner tools; install only missing capabilities from the runner's
# configured, signed Ubuntu repositories. No mirror, trust, or lockfile changes.
set -euo pipefail

fail() {
  printf 'Audio tools setup failed: %s\n' "$*" >&2
  exit 1
}

command -v timeout >/dev/null || fail 'GNU timeout is required.'
# Ubuntu's python3-venv package belongs to the system interpreter, not a Python
# selected later by setup-python. The override permits isolated offline tests.
system_python="${AUDIO_TOOLS_SYSTEM_PYTHON:-/usr/bin/python3}"
timeout --kill-after=10s 10s "$system_python" -I -c \
  'import sys; print("System Python:", sys.executable, sys.version.split()[0])' \
  || fail 'The system Python interpreter is not usable.'

check_binary() {
  local binary="$1" version
  command -v "$binary" >/dev/null || return 1
  version="$(timeout --kill-after=10s 10s "$binary" -version)" || return 1
  [[ -n "$version" ]] || return 1
  printf '%s: %s\n' "$(command -v "$binary")" "${version%%$'\n'*}"
}

check_venv() {
  # Exercise venv and its bundled pip without installing anything from a network.
  timeout --kill-after=10s 20s "$system_python" -I -c '
# audio-tools:venv
import ensurepip
import pathlib
import subprocess
import tempfile
import venv
with tempfile.TemporaryDirectory(prefix="ci-audio-venv-") as directory:
    venv.EnvBuilder(with_pip=True).create(directory)
    result = subprocess.run(
        [str(pathlib.Path(directory) / "bin" / "python"), "-I", "-m", "pip", "--version"],
        check=True, capture_output=True, text=True, timeout=10,
    )
    print("System Python venv/ensurepip:", ensurepip.version(), result.stdout.strip())
'
}

check_sndfile() {
  timeout --kill-after=10s 10s "$system_python" -I -c '
# audio-tools:sndfile
import ctypes
import ctypes.util
name = ctypes.util.find_library("sndfile")
if not name:
    raise RuntimeError("libsndfile could not be located")
library = ctypes.CDLL(name)
library.sf_version_string.restype = ctypes.c_char_p
version = library.sf_version_string()
if not version:
    raise RuntimeError("libsndfile did not report its version")
print("Native libsndfile:", name, version.decode("utf-8"))
'
}

printf '\nChecking existing CPU audio capabilities\n'
missing=()
ffmpeg_ok=true
check_binary ffmpeg || ffmpeg_ok=false
check_binary ffprobe || ffmpeg_ok=false
if [[ "$ffmpeg_ok" != true ]]; then missing+=(ffmpeg); fi
if ! check_venv; then missing+=(python3-venv); fi
if ! check_sndfile; then missing+=(libsndfile1); fi

if ((${#missing[@]} == 0)); then
  printf '\nAll CPU audio capabilities are usable; no apt commands needed.\n'
  exit 0
fi

# Never mutate a developer machine or a persistent self-hosted runner.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  fail 'Installing missing packages requires a disposable GitHub-hosted Actions job.'
fi
printf '\nInstalling missing CPU audio packages only:'
printf ' %s' "${missing[@]}"
printf '\nPackage source: existing runner-configured Ubuntu repositories; apt signature verification remains enabled.\n'

apt_options=(
  -o Acquire::Retries=1
  -o Acquire::http::Timeout=20
  -o Acquire::https::Timeout=20
  -o DPkg::Lock::Timeout=15
)
# Run timeout as root so it can signal apt and its children. A timeout or any
# command error fails the step; there is no unbounded retry or fallback install.
sudo -n timeout --kill-after=10s 60s apt-get "${apt_options[@]}" \
  -o APT::Update::Error-Mode=any update
sudo -n timeout --kill-after=10s 180s apt-get "${apt_options[@]}" \
  install -y --no-install-recommends "${missing[@]}"

printf '\nRechecking required CPU audio capabilities after installation\n'
check_binary ffmpeg || fail 'ffmpeg is still unusable after installation.'
check_binary ffprobe || fail 'ffprobe is still unusable after installation.'
check_venv || fail 'System Python venv/ensurepip is still unusable after installation.'
check_sndfile || fail 'Native libsndfile is still unusable after installation.'
printf '\nInstalled package versions:\n'
dpkg-query -W -f='${binary:Package} ${Version}\n' "${missing[@]}"
printf '\nVerified CPU audio tools.\n'
