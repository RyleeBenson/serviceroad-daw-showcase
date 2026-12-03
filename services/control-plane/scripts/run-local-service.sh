#!/bin/sh
set -eu

service=${1:?usage: run-local-service.sh api|worker}
case "$service" in
  api|worker) ;;
  *) echo "unknown service: $service" >&2; exit 64 ;;
esac

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$repo_dir"
umask 077
exec node --env-file-if-exists=.env "src/$service.mjs"
