#!/usr/bin/env bash
# Local, bounded build only. Does not pull explicitly, push, deploy, or run a GPU.
set -euo pipefail
if [[ $# != 3 || ! "$2" =~ ^[a-f0-9]{64}$ || ! "$3" =~ ^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9_.-]+$ ]]; then
  echo 'Usage: build.sh /absolute/sealed-context RETAINED_SHA256 local-image:tag' >&2
  exit 2
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
context="$(cd -- "$1" && pwd)"
expected="$2"
tag="$3"
command -v docker >/dev/null || { echo 'Docker is required; no image build was performed.' >&2; exit 2; }
command -v timeout >/dev/null || { echo 'GNU timeout is required for the bounded local build.' >&2; exit 2; }
python3 -I -S "$script_dir/sealed_bundle.py" verify --context "$context" --expected-sha256 "$expected"
base='docker.io/pytorch/pytorch@sha256:dab81780fd94483b67b4b5679cc0024939b08e48540d39476d284cb29002ed69'
# The approved builder must already have this exact image. No mutable base fallback.
docker image inspect "$base" >/dev/null
receipt="${context}.build-receipt.json"
iid="${context}.iid"
[[ ! -e "$receipt" && ! -e "$iid" ]] || { echo 'Receipt/IID already exists; use a fresh context for a fresh build.' >&2; exit 2; }
timeout --signal=TERM --kill-after=30s 30m docker build \
  --network=none --pull=false --platform=linux/amd64 \
  --build-arg "BUNDLE_SHA256=$expected" --iidfile "$iid" \
  --tag "$tag" --file "$context/Dockerfile" "$context"
python3 -I -S - "$expected" "$base" "$tag" "$iid" "$receipt" <<'PY'
import json,pathlib,re,sys
seal,base,tag,iid,out=sys.argv[1:]
image=pathlib.Path(iid).read_text().strip()
if not re.fullmatch(r'sha256:[a-f0-9]{64}',image): raise SystemExit('Invalid local image ID; no success receipt written')
with pathlib.Path(out).open('x') as stream:
    json.dump(dict(schemaVersion=1,sealedContextSha256=seal,baseImage=base,platform='linux/amd64',
        localImageId=image,localTag=tag,buildNetwork='none',imageBuilt=True,
        registryDigest=None,pushed=False,deployed=False,gpuQualified=False,ownerAccepted=False),stream,indent=2)
    stream.write('\n')
print('Local build receipt: '+out+'; registry digest and live qualification remain unestablished.')
PY
