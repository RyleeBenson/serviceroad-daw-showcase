#!/usr/bin/env bash
# Package the existing built image. Never rebuild, push, or prune images.
set -euo pipefail

# Never reclaim a developer's or persistent self-hosted runner's build cache.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo 'CPU packaging cache cleanup requires a disposable GitHub-hosted Actions job.' >&2
  exit 1
fi
: "${RELEASE_COMMIT:?RELEASE_COMMIT is required}"
: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
[[ "$RELEASE_COMMIT" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse HEAD)" = "$RELEASE_COMMIT"
test "$(cat "$RUNNER_TEMP/sampled-runtime/commit")" = "$RELEASE_COMMIT"
expected_id="$(cat "$RUNNER_TEMP/sampled-runtime/image-id")"
[[ "$expected_id" =~ ^sha256:[0-9a-f]{64}$ ]]
image="service-road-control-ci:$RELEASE_COMMIT"
assert_selected_image() {
  test "$(docker image inspect --format='{{.Id}}' "$image")" = "$expected_id"
}
assert_selected_image

# Refuse stale output; only a complete validated package may occupy this path.
test ! -e .release/cpu
test ! -L .release/cpu
mkdir -p .release
stage="$(mktemp -d .release/cpu-package.XXXXXX)"
trap 'rm -rf -- "$stage"' EXIT

printf '\nCPU packaging disk and cache usage before cache cleanup\n'
df -h . "$RUNNER_TEMP"
docker system df
# This script runs only on the disposable CI job, after immutable identity capture.
# Reclaim unused builder cache while retaining the exact tagged runtime image.
docker builder prune --all --force
assert_selected_image
printf '\nCPU packaging disk and cache usage after cache cleanup\n'
df -h . "$RUNNER_TEMP"
docker system df

# pipefail catches a failed producer even if gzip accepts its partial stream.
docker save "$image" | gzip -n -1 > "$stage/image.tar.gz"
gzip -t "$stage/image.tar.gz"
tar -tzf "$stage/image.tar.gz" > "$stage/archive-entries"
# GNU tar can accept a short/empty stream without reporting a read error.
test -s "$stage/archive-entries"
rm -- "$stage/archive-entries"
assert_selected_image
# Exercise the promotion-side reader without credentials, rebuilding, or removing
# the selected image. Stream the compressed archive directly; no second tar copy.
docker load < "$stage/image.tar.gz"
assert_selected_image
docker run --rm --network none --entrypoint sh "$image" scripts/runtime-readiness.sh
assert_selected_image
printf '%s\n' "$expected_id" > "$stage/image-id"
printf '%s\n' "$RELEASE_COMMIT" > "$stage/commit"
(cd "$stage" && sha256sum image.tar.gz > image.tar.gz.sha256)
mv -T -- "$stage" .release/cpu
printf '\nValidated CPU archive for %s (%s)\n' "$RELEASE_COMMIT" "$expected_id"
du -h .release/cpu/image.tar.gz
df -h . "$RUNNER_TEMP"
