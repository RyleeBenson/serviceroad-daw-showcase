#!/bin/sh
# Install (but never load) the per-user API and worker launchd jobs.
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
node_bin=$(command -v node)
az_bin=$(command -v az || true)
if [ -z "$az_bin" ]; then
  echo 'Azure CLI is unavailable; the control plane uses AzureCliCredential for SQL access.' >&2
  exit 1
fi
agent_dir="$HOME/Library/LaunchAgents"
log_dir="$HOME/Library/Logs/ServiceRoadControlPlane"

if ! node --version >/dev/null 2>&1; then echo 'Node.js is unavailable.' >&2; exit 1; fi
if [ ! -f "$repo_dir/.env" ]; then echo "Missing $repo_dir/.env" >&2; exit 1; fi
for port in 8787 8788; do
  if /usr/sbin/lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already listening; stop the existing process before installing the launchd jobs." >&2
    exit 1
  fi
done

umask 077
mkdir -p "$agent_dir" "$log_dir"
chmod 700 "$log_dir"

for service in api worker; do
  case "$service" in
    api) label='ca.serviceroad.music-control-api' ;;
    worker) label='ca.serviceroad.music-control-worker' ;;
  esac
  output="$agent_dir/$label.plist"
  python3 - "$service" "$label" "$repo_dir" "$node_bin" "$az_bin" "$log_dir" "$output" <<'PY'
import os, plistlib, sys
service, label, repo, node, az, logs, output = sys.argv[1:]
program = f"{repo}/scripts/run-local-service.sh"
doc = {
    "Label": label,
    "ProgramArguments": [program, service],
    "WorkingDirectory": repo,
    "EnvironmentVariables": {
        "HOME": os.environ["HOME"],
        "PATH": f"{os.path.dirname(node)}:{os.path.dirname(az)}:/usr/bin:/bin:/usr/sbin:/sbin",
    },
    "RunAtLoad": True,
    "KeepAlive": True,
    "ThrottleInterval": 10,
    "ProcessType": "Background",
    "StandardOutPath": f"{logs}/{service}.log",
    "StandardErrorPath": f"{logs}/{service}.error.log",
}
with open(output, "wb") as f:
    plistlib.dump(doc, f, fmt=plistlib.FMT_XML, sort_keys=True)
os.chmod(output, 0o600)
PY
done

echo "Installed launchd definitions (not loaded) in $agent_dir"
echo "Logs will go to $log_dir"
echo "Before loading, verify the .env file is private: chmod 600 '$repo_dir/.env'"
echo "Start later with: launchctl bootstrap gui/$(id -u) '$agent_dir/ca.serviceroad.music-control-api.plist'"
echo "Then load the worker plist the same way."
