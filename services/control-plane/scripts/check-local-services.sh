#!/bin/sh
set -eu
api_url=${CONTROL_API_HEALTH_URL:-http://127.0.0.1:8787/healthz}
worker_url=${CONTROL_WORKER_HEALTH_URL:-http://127.0.0.1:8788/healthz}
printf 'API: '
curl --fail --silent --show-error --max-time 3 "$api_url"
printf '\nWorker: '
curl --fail --silent --show-error --max-time 3 "$worker_url"
printf '\n'
